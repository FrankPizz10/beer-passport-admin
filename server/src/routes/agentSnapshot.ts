import { Router, Request, Response, NextFunction } from 'express';
import { AgentSnapshotError, AgentSnapshotScope, readAgentSnapshot } from '../agentSnapshot';

export type AgentReaderAuth = {
  uids: string[];
  verify: (token: string) => Promise<{ uid?: string; user_id?: string } | null>;
};

export const parseAgentScope = (query: Request['query']): AgentSnapshotScope | null => {
  if (Object.keys(query).some(k => !['batches', 'artwork'].includes(k))) return null;
  const raw = query.batches;
  if (raw !== undefined && typeof raw !== 'string') return null;
  const parts = typeof raw === 'string' && raw !== '' ? raw.split(',') : [];
  if (parts.length > 20 || parts.some(p => !/^[1-9]\d{0,9}$/.test(p) || Number(p) > 2147483647)) return null;
  const batchIds = parts.map(Number);
  if (new Set(batchIds).size !== batchIds.length) return null;
  if (query.artwork !== undefined && query.artwork !== '0' && query.artwork !== '1') return null;
  return { batchIds: batchIds.sort((a, b) => a - b), artwork: query.artwork === '1' };
};

export const createAgentSnapshotRouter = (client: any, auth: AgentReaderAuth) => {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (_req.method !== 'GET') return res.status(405).json({ error: 'method_not_allowed' });
    next();
  });
  router.get('/catalog-snapshot', async (req: Request, res: Response) => {
    const match = /^Bearer ([^\s]+)$/i.exec(req.get('authorization') || '');
    if (!match) return res.status(401).json({ error: 'unauthenticated' });
    if (!auth.uids.length || !client) return res.status(503).json({ error: 'reader_unavailable' });
    let identity: Awaited<ReturnType<AgentReaderAuth['verify']>>;
    try { identity = await auth.verify(match[1]); }
    catch { return res.status(401).json({ error: 'unauthenticated' }); }
    const uid = identity?.uid || identity?.user_id;
    if (!uid) return res.status(401).json({ error: 'unauthenticated' });
    if (!auth.uids.includes(uid)) return res.status(403).json({ error: 'forbidden' });
    const scope = parseAgentScope(req.query);
    if (!scope) return res.status(400).json({ error: 'invalid_scope' });
    try {
      return res.json(await readAgentSnapshot(client, scope));
    } catch (e) {
      const code = e instanceof AgentSnapshotError ? e.code : 'reader_unavailable';
      return res.status(code === 'scope_too_large' ? 422 : code === 'scope_not_found' ? 404 : code === 'artwork_unavailable' ? 400 : 503).json({ error: code });
    }
  });
  router.use((_req: Request, res: Response, _next: NextFunction) => res.status(405).json({ error: 'method_not_allowed' }));
  return router;
};
