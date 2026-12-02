import express from 'express';
import request from 'supertest';
import { createCollectionAdminRouter } from './collectionAdmin';

const activeCollection = {
  id: 4,
  name: 'Pool Party',
  description: 'Summer beers',
  difficulty: 2,
  retired_at: null,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_at: new Date('2026-01-01T00:00:00.000Z'),
};

function makeDb(options: { retired?: boolean; activeBeer?: boolean } = {}) {
  const collection = options.retired
    ? { ...activeCollection, retired_at: new Date('2026-02-01T00:00:00.000Z') }
    : activeCollection;
  const membership = { id: 7, collection_id: 4, beer_id: 101 };
  const tx = {
    $queryRaw: jest.fn(async () => []),
    collections: {
      create: jest.fn(async ({ data }: any) => ({ ...activeCollection, ...data, id: 4 })),
      findUnique: jest.fn(async () => collection),
      update: jest.fn(async ({ data }: any) => ({ ...collection, ...data })),
    },
    beers: {
      findFirst: jest.fn(async () => options.activeBeer === false ? null : { id: 101 }),
    },
    collection_beers: {
      create: jest.fn(async ({ data }: any) => ({ ...membership, ...data })),
      findUnique: jest.fn(async () => membership),
      delete: jest.fn(async () => membership),
      findMany: jest.fn(async () => [{ beer_id: 101 }]),
    },
    collection_history_events: {
      create: jest.fn(async ({ data }: any) => ({ id: 11, ...data })),
    },
    user_badges: {
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const write = {
    $transaction: jest.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
  };
  const read = {
    collection_history_events: {
      count: jest.fn(async () => 0),
      findMany: jest.fn(async () => []),
    },
    collections: {
      findUnique: jest.fn(async () => ({ id: 4 })),
    },
    users: {
      findMany: jest.fn(async () => []),
    },
  };
  return { tx, write, read };
}

function makeApp(role: 'owner' | 'admin', read: any, write: any) {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.adminRole = role;
    res.locals.firebaseUid = 'admin-uid';
    next();
  });
  app.use(createCollectionAdminRouter(read, write));
  return app;
}

describe('collection admin routes', () => {
  it('rejects an authenticated non-owner before accessing the writer', async () => {
    const { read, write } = makeDb();
    const app = makeApp('admin', read, write);
    const response = await request(app)
      .post('/catalog/collections')
      .send({ name: 'New set', description: 'Description', difficulty: 1 });
    expect(response.status).toBe(403);
    expect(write.$transaction).not.toHaveBeenCalled();
  });

  it('fails closed when the owner writer connection is not configured', async () => {
    const { read } = makeDb();
    const app = makeApp('owner', read, null);
    const response = await request(app)
      .post('/catalog/collections')
      .send({ name: 'New set', description: 'Description', difficulty: 1 });
    expect(response.status).toBe(503);
  });

  it('creates a collection and its append-only history event in one transaction', async () => {
    const { read, write, tx } = makeDb();
    const response = await request(makeApp('owner', read, write))
      .post('/catalog/collections')
      .send({ name: 'New set', description: 'Description', difficulty: 1 });
    expect(response.status).toBe(201);
    expect(write.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.collection_history_events.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        collection_id: 4,
        action: 'created',
        actor_uid: 'admin-uid',
      }),
    });
  });

  it('keeps member removal separate from earned badge rows and records it transactionally', async () => {
    const { read, write, tx } = makeDb();
    const response = await request(makeApp('owner', read, write))
      .delete('/catalog/collections/4/members/101');
    expect(response.status).toBe(200);
    expect(tx.collection_beers.delete).toHaveBeenCalledTimes(1);
    expect(tx.collection_history_events.create).toHaveBeenCalledWith({
      data: {
        collection_id: 4,
        action: 'member_removed',
        actor_uid: 'admin-uid',
        before_data: { beer_id: 101, included: true },
        after_data: { beer_id: 101, included: false },
      },
    });
    expect(tx.user_badges.updateMany).not.toHaveBeenCalled();
    expect(tx.user_badges.deleteMany).not.toHaveBeenCalled();
  });

  it('does not add an archived or missing beer to a collection', async () => {
    const { read, write, tx } = makeDb({ activeBeer: false });
    const response = await request(makeApp('owner', read, write))
      .post('/catalog/collections/4/members')
      .send({ beer_id: 101 });
    expect(response.status).toBe(404);
    expect(tx.collection_beers.create).not.toHaveBeenCalled();
    expect(tx.collection_history_events.create).not.toHaveBeenCalled();
  });

  it('does not update a retired collection', async () => {
    const { read, write, tx } = makeDb({ retired: true });
    const response = await request(makeApp('owner', read, write))
      .put('/catalog/collections/4')
      .send({ name: 'Renamed', description: 'Description', difficulty: 3 });
    expect(response.status).toBe(409);
    expect(tx.collections.update).not.toHaveBeenCalled();
    expect(tx.collection_history_events.create).not.toHaveBeenCalled();
  });

  it('retires softly, preserves member rows, and records history in one transaction', async () => {
    const { read, write, tx } = makeDb();
    const response = await request(makeApp('owner', read, write))
      .post('/catalog/collections/4/retire');
    expect(response.status).toBe(200);
    expect(tx.collections.update).toHaveBeenCalledWith({
      where: { id: 4 },
      data: { retired_at: expect.any(Date), updated_at: expect.any(Date) },
    });
    expect(tx.collection_beers.delete).not.toHaveBeenCalled();
    expect(tx.user_badges.deleteMany).not.toHaveBeenCalled();
    expect(tx.collection_history_events.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        collection_id: 4,
        action: 'retired',
        actor_uid: 'admin-uid',
        before_data: expect.objectContaining({ beer_ids: [101] }),
        after_data: expect.objectContaining({ beer_ids: [101] }),
      }),
    });
  });

  it('makes repeat retirement idempotent without adding a second history event', async () => {
    const { read, write, tx } = makeDb({ retired: true });
    const response = await request(makeApp('owner', read, write))
      .post('/catalog/collections/4/retire');
    expect(response.status).toBe(200);
    expect(tx.collections.update).not.toHaveBeenCalled();
    expect(tx.collection_history_events.create).not.toHaveBeenCalled();
  });
});
