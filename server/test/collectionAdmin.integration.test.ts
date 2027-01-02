import { createPostgresAdapter } from '../src/prismaAdapter';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../src/app';

const run = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

run('collection administration preserves earned badge and history rows in PostgreSQL', () => {
  let owner: PrismaClient;
  let viewer: PrismaClient;
  let writer: PrismaClient;
  let adminId: number;
  let collectionId: number;
  let firstBeerId: number;
  let secondBeerId: number;
  let app: any;

  const asOwner = (r: request.Test) => r.set('Authorization', 'Bearer owner-token');
  const asNonOwner = (r: request.Test) => r.set('Authorization', 'Bearer non-owner-token');

  beforeAll(async () => {
    owner = new PrismaClient({
      adapter: createPostgresAdapter(process.env.DISCOVERY_TEST_OWNER_URL as string),
    });
    viewer = new PrismaClient({ adapter: createPostgresAdapter(process.env.DATABASE_URL) });
    writer = new PrismaClient({
      adapter: createPostgresAdapter(process.env.COLLECTION_ADMIN_TEST_WRITER_URL as string),
    });
    const admin = await owner.users.findUnique({ where: { uid: 'integration-admin' } });
    if (!admin) throw new Error('seed user integration-admin missing');
    adminId = admin.id;
    await owner.users.create({
      data: {
        uid: 'integration-collection-non-owner',
        age: 30,
        email: 'integration-collection-non-owner@example.com',
        user_name: 'Collection Non Owner',
      },
    });

    app = createApp({
      prisma: viewer,
      collectionAdminWritePrisma: writer,
      verifyIdToken: async (token: string) => ({
        uid: token === 'non-owner-token' ? 'integration-collection-non-owner' : 'integration-admin',
        user_id: token === 'non-owner-token' ? 'integration-collection-non-owner' : 'integration-admin',
        admin: true,
      }),
      findUserByUid: async (uid: string) => owner.users.findUnique({ where: { uid } }),
      resolveAdminAccess: async (uid: string) => uid === 'integration-admin' ? 'owner' : 'admin',
    });
  });

  afterAll(async () => {
    if (collectionId) {
      await owner.user_badges.deleteMany({ where: { collection_id: collectionId } });
      await owner.collection_history_events.deleteMany({ where: { collection_id: collectionId } });
      await owner.collection_beers.deleteMany({ where: { collection_id: collectionId } });
      await owner.collections.deleteMany({ where: { id: collectionId } });
    }
    const seededBeerIds = [firstBeerId, secondBeerId].filter((id): id is number => Boolean(id));
    if (seededBeerIds.length) {
      await owner.user_beers.deleteMany({ where: { beer_id: { in: seededBeerIds } } });
      await owner.beers.deleteMany({ where: { id: { in: seededBeerIds } } });
    }
    await owner.users.deleteMany({ where: { uid: 'integration-collection-non-owner' } });
    await Promise.all([owner.$disconnect(), viewer.$disconnect(), writer.$disconnect()]);
  });

  it('creates, edits, changes membership, and retires a collection without losing earned badges or audit history', async () => {
    const created = await asOwner(request(app).post('/admin-api/v1/catalog/collections'))
      .send({ name: 'Postgres integration collection', description: 'Disposable integration test', difficulty: 2 });
    expect(created.status).toBe(201);
    collectionId = created.body.id;

    const updated = await asOwner(request(app).put(`/admin-api/v1/catalog/collections/${collectionId}`))
      .send({ name: 'Updated integration collection', description: 'Edited in integration test', difficulty: 3 });
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe('Updated integration collection');

    const firstBeer = await owner.beers.create({ data: { name: 'Collection integration beer one' } });
    const secondBeer = await owner.beers.create({ data: { name: 'Collection integration beer two' } });
    firstBeerId = firstBeer.id;
    secondBeerId = secondBeer.id;

    const addedFirst = await asOwner(request(app).post(`/admin-api/v1/catalog/collections/${collectionId}/members`))
      .send({ beer_id: firstBeerId });
    expect(addedFirst.status).toBe(201);
    const addedSecond = await asOwner(request(app).post(`/admin-api/v1/catalog/collections/${collectionId}/members`))
      .send({ beer_id: secondBeerId });
    expect(addedSecond.status).toBe(201);

    await owner.user_beers.create({ data: { user_id: adminId, beer_id: firstBeerId, liked: false } });
    await owner.user_beers.create({ data: { user_id: adminId, beer_id: secondBeerId, liked: false } });
    const badgeBefore = await owner.user_badges.create({
      data: { user_id: adminId, collection_id: collectionId, earned: true, progress: 1 },
    });
    const historyBefore = await owner.collection_history_events.count({ where: { collection_id: collectionId } });

    const forbiddenWrite = await asNonOwner(request(app).post(`/admin-api/v1/catalog/collections/${collectionId}/retire`));
    expect(forbiddenWrite.status).toBe(403);

    const removed = await asOwner(request(app).delete(
      `/admin-api/v1/catalog/collections/${collectionId}/members/${firstBeerId}`,
    ));
    expect(removed.status).toBe(200);
    const badgeAfterRemoval = await owner.user_badges.findUnique({
      where: { user_id_collection_id: { user_id: adminId, collection_id: collectionId } },
    });
    expect(badgeAfterRemoval).toMatchObject({ id: badgeBefore.id, earned: true, progress: 1 });
    expect(await owner.collection_beers.count({ where: { collection_id: collectionId } })).toBe(1);
    expect(await owner.collection_history_events.count({ where: { collection_id: collectionId } })).toBe(historyBefore + 1);

    const detailBeforeRetirement = await asOwner(request(app).get(
      `/admin-api/v1/catalog/collections/${collectionId}`,
    ));
    expect(detailBeforeRetirement.status).toBe(200);
    expect(detailBeforeRetirement.body.members).toHaveLength(1);

    const retired = await asOwner(request(app).post(`/admin-api/v1/catalog/collections/${collectionId}/retire`));
    expect(retired.status).toBe(200);
    expect(retired.body.retired_at).toBeTruthy();

    const badgeAfterRetirement = await owner.user_badges.findUnique({
      where: { user_id_collection_id: { user_id: adminId, collection_id: collectionId } },
    });
    expect(badgeAfterRetirement).toMatchObject({ id: badgeBefore.id, earned: true, progress: 1 });
    expect(await owner.collection_beers.count({ where: { collection_id: collectionId } })).toBe(1);

    const history = await owner.collection_history_events.findMany({
      where: { collection_id: collectionId },
      orderBy: { id: 'asc' },
    });
    expect(history.map(event => event.action)).toEqual([
      'created', 'updated', 'member_added', 'member_added', 'member_removed', 'retired',
    ]);
    expect(history[4].after_data).toEqual({ beer_id: firstBeerId, included: false });
    expect(history[5].after_data).toMatchObject({ beer_ids: [secondBeerId] });

    const detailAfterRetirement = await asOwner(request(app).get(
      `/admin-api/v1/catalog/collections/${collectionId}`,
    ));
    expect(detailAfterRetirement.status).toBe(200);
    expect(detailAfterRetirement.body.retired_at).toBeTruthy();
    expect(detailAfterRetirement.body.members).toHaveLength(1);
  });
});
