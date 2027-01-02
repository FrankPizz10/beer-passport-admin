// Express app assembly. Every route is GET-only except the image approval,
// catalog review, collection admin, and discovery review endpoints. Each
// write area uses its own narrowly scoped database client where applicable.
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { getPrisma } from './db';
import { getWritePrisma } from './writeDb';
import { getDiscoveryWritePrisma } from './discoveryWriteDb';
import { getAuthVerifier, AuthVerifier } from './firebase';
import { createDecodeAdminToken, defaultFindUserByUid } from './middleware/decodeAdminToken';
import decodeAdminToken from './middleware/decodeAdminToken';
import { createCatalogRouter } from './routes/catalog';
import { createUsersRouter } from './routes/users';
import { createAdminRouter } from './routes/admin';
import { resolveAdminAccess, AdminAccessRole } from './adminAccess';
import { getAdminAccessWritePrisma } from './adminAccessDb';
import { getCatalogWritePrisma } from './catalogWriteDb';
import { getCollectionAdminWritePrisma } from './collectionAdminWriteDb';
import { createCatalogChangesRouter } from './routes/catalogChanges';
import { createCollectionAdminRouter } from './routes/collectionAdmin';
import { createImagesRouter } from './routes/images';
import { createImageApprovalsRouter } from './routes/imageApprovals';
import { createDiscoveryRouter } from './routes/discovery';
import { createDiscoveryMatchRouter } from './routes/discoveryMatch';
import { createDiscoveryDecisionsRouter } from './routes/discoveryDecisions';
import { createCatalogBatchPreparationRouter } from './routes/catalogBatchPreparation';
import { createDiscoveryImagesRouter, DiscoveryImageServices } from './routes/discoveryImages';
import { createDiscoveryManifestsRouter } from './routes/discoveryManifests';
import { createAnalyticsRouter } from './routes/analytics';
import { AnalyticsDataClient, createGa4AnalyticsClient, readGa4ClientConfig } from './analyticsClient';
import { getDefaultPresigner, PresignGetUrl } from './imageStorage';
import { sendError, notFound } from './errors';
import { installRequestLogging } from './observability';
import { getAgentSnapshotPrisma } from './agentSnapshotDb';
import { AgentReaderAuth, createAgentSnapshotRouter } from './routes/agentSnapshot';

export type AppDeps = {
  prisma?: any;
  agentSnapshotClient?: any;
  agentReaderAuth?: AgentReaderAuth;
  writePrisma?: any;
  discoveryWritePrisma?: any;
  verifyIdToken?: (token: string) => Promise<any>;
  findUserByUid?: (uid: string) => Promise<any>;
  firebaseVerifier?: AuthVerifier;
  resolveAdminAccess?: (uid: string) => Promise<AdminAccessRole | null>;
  adminAccessWritePrisma?: any;
  catalogWritePrisma?: any;
  collectionAdminWritePrisma?: any;
  presignGetUrl?: PresignGetUrl | null;
  discoveryImageServices?: DiscoveryImageServices;
  discoveryManifestApproverIds?: number[];
  // Injected GA4 Data API client for the analytics route. Undefined
  // means "build the real client from the environment" (null when
  // Analytics is not configured); tests inject a fake or null.
  analyticsDataClient?: AnalyticsDataClient | null;
};

export const createApp = (deps: AppDeps = {}) => {
  const app = express();
  installRequestLogging(app);
  const origin = process.env.ADMIN_ORIGIN || 'http://localhost:3000';
  app.use(cors({ origin }));
  app.use(express.json());

  app.get('/admin-api/v1/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  const prisma = deps.prisma || getPrisma();
  let authMiddleware: any;
  if (deps.verifyIdToken || deps.findUserByUid) {
    const verifier = deps.firebaseVerifier || getAuthVerifier();
    authMiddleware = createDecodeAdminToken({
      verifyIdToken: deps.verifyIdToken || ((token: string) => verifier.verifyIdToken(token)),
      findUserByUid: deps.findUserByUid || defaultFindUserByUid,
      resolveAccess: deps.resolveAdminAccess || ((uid) => resolveAdminAccess(prisma, uid, process.env.ADMIN_OWNER_UID)),
    });
  } else if (deps.prisma) {
    // Tests that inject only a Prisma stub still need the default user
    // lookup pointed at that stub, not at a real database.
    const verifier = deps.firebaseVerifier || getAuthVerifier();
    authMiddleware = createDecodeAdminToken({
      verifyIdToken: (token: string) => verifier.verifyIdToken(token),
      findUserByUid: async (uid: string) =>
        prisma.users.findUnique({ where: { uid }, select: { id: true, uid: true, email: true, user_name: true } }),
      resolveAccess: deps.resolveAdminAccess || ((uid) => resolveAdminAccess(prisma, uid, process.env.ADMIN_OWNER_UID)),
    });
  } else {
    authMiddleware = decodeAdminToken;
  }

  const presignGetUrl =
    deps.presignGetUrl !== undefined ? deps.presignGetUrl : getDefaultPresigner();

  // The write client is null when DATABASE_URL_WRITE is unset; the
  // approval endpoints then answer 503 and everything else is unaffected.
  const writePrisma =
    deps.writePrisma !== undefined ? deps.writePrisma : getWritePrisma();

  const collectionAdminWritePrisma =
    deps.collectionAdminWritePrisma !== undefined
      ? deps.collectionAdminWritePrisma
      : getCollectionAdminWritePrisma();

  // Likewise null when DATABASE_URL_DISCOVERY_WRITE is unset; the
  // discovery decision endpoints then answer 503 and all browsing is
  // unaffected.
  const discoveryWritePrisma =
    deps.discoveryWritePrisma !== undefined
      ? deps.discoveryWritePrisma
      : getDiscoveryWritePrisma();

  // Separate identity allowlist and database connection. This router never
  // inherits Admin grants and never mounts a write handler.
  app.use('/agent-api/v1', createAgentSnapshotRouter(
    deps.agentSnapshotClient !== undefined ? deps.agentSnapshotClient : getAgentSnapshotPrisma(),
    deps.agentReaderAuth || {
      uids: (process.env.AGENT_READER_UIDS || '').split(',').map(s => s.trim()).filter(Boolean),
      verify: token => getAuthVerifier().verifyIdToken(token),
    },
  ));

  const api = express.Router();
  api.use(authMiddleware);
  api.use((_req, res, next) => {
    res.locals.collectionAdminWritesEnabled = Boolean(collectionAdminWritePrisma);
    next();
  });
  api.use(createCatalogRouter(prisma));
  api.use(createCollectionAdminRouter(prisma, collectionAdminWritePrisma));
  api.use(createCatalogChangesRouter(prisma, deps.catalogWritePrisma !== undefined ? deps.catalogWritePrisma : getCatalogWritePrisma()));
  api.use(createUsersRouter(prisma));
  api.use(createAdminRouter(prisma, deps.firebaseVerifier, deps.adminAccessWritePrisma !== undefined ? deps.adminAccessWritePrisma : getAdminAccessWritePrisma()));
  api.use(createImagesRouter(prisma, presignGetUrl));
  api.use(createImageApprovalsRouter(prisma, writePrisma));
  // The GA4 client is null when GA4_PROPERTY_ID or a Google credential
  // is missing; the analytics route then answers 503
  // `analytics_not_configured` and everything else is unaffected.
  // GA4_TIMEZONE (the property reporting timezone) is read from the
  // same config and passed to the router, which validates it per
  // request; an invalid value also answers 503, never a silent
  // fallback to another zone.
  const analyticsDataClient =
    deps.analyticsDataClient !== undefined ? deps.analyticsDataClient : createGa4AnalyticsClient();
  api.use(createAnalyticsRouter({ getClient: () => analyticsDataClient, timeZone: readGa4ClientConfig().timeZone }));
  api.use(createDiscoveryRouter(prisma));
  api.use(createDiscoveryMatchRouter(prisma));
  api.use(createDiscoveryDecisionsRouter(prisma, discoveryWritePrisma));
  api.use(createCatalogBatchPreparationRouter(prisma, discoveryWritePrisma));
  if (deps.discoveryImageServices) {
    api.use(createDiscoveryImagesRouter(prisma, discoveryWritePrisma, deps.discoveryImageServices));
  } else {
    api.use(createDiscoveryImagesRouter(prisma, discoveryWritePrisma));
  }
  api.use(createDiscoveryManifestsRouter(
    prisma,
    discoveryWritePrisma,
    deps.discoveryManifestApproverIds !== undefined
      ? { approverUserIds: deps.discoveryManifestApproverIds }
      : {},
  ));
  app.use('/admin-api/v1', api);

  app.use((_req: Request, res: Response) => {
    sendError(res, notFound('Resource not found.'));
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    sendError(res, err);
  });

  return app;
};

export default createApp;
