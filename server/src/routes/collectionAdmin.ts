import { Router, Request, Response } from 'express';
import {
  addBeerToCollectionWithHistory,
  createCollectionWithHistory,
  parseCollectionInput,
  removeBeerFromCollectionWithHistory,
  retireCollectionWithHistory,
  updateCollectionWithHistory,
} from '../collectionAdmin';
import { conflict, forbidden, invalidParameter, notFound, sendError, serviceUnavailable } from '../errors';
import { parseIdParam, parsePagination, paginationResult, skipFor } from '../pagination';

const wrap = (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response) => {
    fn(req, res).catch(error => {
      if ((error as { code?: string })?.code === 'P2002') {
        return sendError(res, conflict('A collection with these values or membership already exists.'));
      }
      if ((error as { code?: string })?.code === 'P2003') {
        return sendError(res, conflict('A referenced catalog record no longer exists.'));
      }
      return sendError(res, error);
    });
  };

export function createCollectionAdminRouter(read: any, write: any) {
  const router = Router();
  const owner = (res: Response) => {
    if (res.locals.adminRole !== 'owner') throw forbidden('Owner access required to change collections.');
  };
  const writable = () => {
    if (!write) throw serviceUnavailable('Collection administration is not configured.');
    return write;
  };

  router.post('/catalog/collections', wrap(async (req, res) => {
    owner(res);
    const db = writable();
    const input = parseCollectionInput(req.body);
    const collection = await createCollectionWithHistory(db, input, res.locals.firebaseUid);
    res.status(201).json(collection);
  }));

  router.put('/catalog/collections/:id', wrap(async (req, res) => {
    owner(res);
    const db = writable();
    const id = parseIdParam(req.params.id);
    const input = parseCollectionInput(req.body);
    const collection = await updateCollectionWithHistory(db, id, input, res.locals.firebaseUid);
    res.json(collection);
  }));

  router.post('/catalog/collections/:id/members', wrap(async (req, res) => {
    owner(res);
    const db = writable();
    const collectionId = parseIdParam(req.params.id);
    const beerId = Number(req.body?.beer_id);
    if (!Number.isSafeInteger(beerId) || beerId < 1) {
      throw invalidParameter('beer_id must be a positive whole number.');
    }
    const membership = await addBeerToCollectionWithHistory(db, collectionId, beerId, res.locals.firebaseUid);
    res.status(201).json(membership);
  }));

  router.delete('/catalog/collections/:id/members/:beerId', wrap(async (req, res) => {
    owner(res);
    const db = writable();
    const collectionId = parseIdParam(req.params.id);
    const beerId = parseIdParam(req.params.beerId);
    const membership = await removeBeerFromCollectionWithHistory(db, collectionId, beerId, res.locals.firebaseUid);
    res.json(membership);
  }));

  router.post('/catalog/collections/:id/retire', wrap(async (req, res) => {
    owner(res);
    const db = writable();
    const id = parseIdParam(req.params.id);
    const collection = await retireCollectionWithHistory(db, id, res.locals.firebaseUid);
    res.json(collection);
  }));

  router.get('/catalog/collections/:id/history', wrap(async (req, res) => {
    const id = parseIdParam(req.params.id);
    const pagination = parsePagination(req.query as any);
    const [total, events] = await Promise.all([
      read.collection_history_events.count({ where: { collection_id: id } }),
      read.collection_history_events.findMany({
        where: { collection_id: id },
        orderBy: { id: 'desc' },
        skip: skipFor(pagination),
        take: pagination.pageSize,
        select: {
          id: true,
          collection_id: true,
          action: true,
          actor_uid: true,
          before_data: true,
          after_data: true,
          created_at: true,
        },
      }),
    ]);
    if (total === 0 && !(await read.collections.findUnique({ where: { id }, select: { id: true } }))) {
      throw notFound('Collection not found.');
    }
    const uids = [...new Set(events.map((event: any) => event.actor_uid))];
    const users = uids.length
      ? await read.users.findMany({ where: { uid: { in: uids } }, select: { uid: true, user_name: true } })
      : [];
    const names = new Map(users.map((user: any) => [user.uid, user.user_name]));
    res.json({
      results: events.map((event: any) => ({
        id: event.id,
        collection_id: event.collection_id,
        action: event.action,
        actor_name: names.get(event.actor_uid) ?? 'Admin account',
        before_data: event.before_data,
        after_data: event.after_data,
        created_at: event.created_at,
      })),
      pagination: paginationResult(pagination.page, pagination.pageSize, total),
    });
  }));

  return router;
}
