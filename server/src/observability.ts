import { Express, NextFunction, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { createPostgresAdapter } from './prismaAdapter';

type Level = 'info' | 'warn' | 'error';

const safeMessage = (message: string) =>
  message
    .replace(/\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s"'`]+/gi, '$1://[REDACTED]')
    .replace(/([?&](?:password|token|secret|access_token|refresh_token)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(\bauthorization\b\s*[:=]\s*)(?:(?:bearer|basic)\s+)?[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(password|token|secret|private[_-]?key|authorization)(\s*[:=]\s*)[^\s,;]+/gi, '$1$2[REDACTED]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(
      /\b(?:SELECT|INSERT|UPDATE|DELETE|MERGE|UPSERT|CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COMMENT|EXPLAIN|ANALYZE|BEGIN|START|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|SET|RESET|SHOW|CALL|DO|COPY|LOCK|UNLOCK|VACUUM|REFRESH|REINDEX|CLUSTER|PREPARE|EXECUTE|DECLARE|FETCH|WITH)\b[\s\S]*/i,
      '[REDACTED_SQL]',
    );

const emit = (level: Level, event: string, fields: Record<string, unknown> = {}) => {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    service: 'beerpassport-admin-api',
    event,
    ...fields,
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
};

export const installRequestLogging = (app: Express) => {
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = randomUUID();
    const started = process.hrtime.bigint();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.on('finish', () => {
      const routePath = req.route?.path;
      const route = typeof routePath === 'string' ? `${req.baseUrl}${routePath}` : 'unmatched';
      const statusCode = res.statusCode;
      emit(statusCode >= 500 ? 'error' : statusCode >= 400 ? 'warn' : 'info', 'http_request', {
        requestId,
        method: req.method,
        route,
        statusCode,
        durationMs: Number((Number(process.hrtime.bigint() - started) / 1_000_000).toFixed(2)),
      });
    });
    next();
  });
};

export const createObservedPrismaClient = (
  clientRole: string,
  url: string | undefined,
): PrismaClient => {
  const client = new PrismaClient({
    adapter: createPostgresAdapter(url, clientRole === 'viewer' ? 3 : 1),
    log: [
      { emit: 'event', level: 'error' },
      { emit: 'event', level: 'warn' },
    ],
  });
  client.$on('error', event =>
    emit('error', 'database_client_event', {
      clientRole,
      target: event.target,
      message: safeMessage(event.message),
    }),
  );
  client.$on('warn', event =>
    emit('warn', 'database_client_event', {
      clientRole,
      target: event.target,
      message: safeMessage(event.message),
    }),
  );
  return client;
};

export const logCaughtError = (error: unknown, requestId: string) => {
  const err = error instanceof Error ? error : new Error('Non-Error exception');
  const frames = err.stack
    ?.split('\n')
    .slice(1)
    .filter(line => /^\s+at\s/.test(line))
    .map(line => line.trim());
  emit('error', 'application_error', {
    requestId,
    error: {
      type: err.name,
      message: safeMessage(err.message),
      ...(frames?.length ? { stack: frames } : {}),
    },
  });
};

export const logImageFetchRateLimit = (config: {
  limit: number;
  source: 'default' | 'env';
  clamped: boolean;
  invalid: boolean;
}) => {
  emit(config.clamped || config.invalid ? 'warn' : 'info', 'discovery_image_fetch_rate_limit_configured', {
    limit: config.limit,
    source: config.source,
    clamped: config.clamped,
    invalid: config.invalid,
  });
};

export const logStartup = (port: number) => emit('info', 'server_started', { port });
