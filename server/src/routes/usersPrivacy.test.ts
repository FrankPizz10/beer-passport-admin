import request from 'supertest';
import { createApp } from '../app';

const profile = {
  id: 7, user_name: 'alice', email: 'alice@example.com', age: 31, uid: 'firebase-alice',
  private: true, created_at: '2025-01-01', updated_at: '2025-02-01',
  notification_token: 'never-return', _count: { user_beers: 3, user_badges: 2, notifications: 4 },
};
const selectProfile = (select: Record<string, any>) =>
  Object.fromEntries(Object.keys(select).filter((key) => key in profile).map((key) => [key, profile[key as keyof typeof profile]]));

function setup() {
  const grants = new Set(['admin']);
  const activity = () => ({
    count: jest.fn(async () => 0),
    findMany: jest.fn(async () => []),
  });
  const prisma = {
    $queryRaw: jest.fn(async (_sql: unknown, uid: string) => grants.has(uid) ? [{ uid }] : []),
    users: {
      count: jest.fn(async () => 1),
      findMany: jest.fn(async ({ select }: { select: Record<string, any> }) => [selectProfile(select)]),
      findUnique: jest.fn(async ({ select }: { select: Record<string, any> }) => selectProfile(select)),
    },
    user_beers: activity(), user_badges: activity(), friends: activity(), notifications: activity(),
    beers: { ...activity(), findUnique: jest.fn(async () => null) },
  };
  const app = createApp({
    prisma, verifyIdToken: async (token: string) => ({ uid: token }),
    findUserByUid: async () => ({ id: 1 }),
    writePrisma: null, discoveryWritePrisma: null, presignGetUrl: null,
  });
  const get = (path: string, token?: string) => {
    const req = request(app).get('/admin-api/v1' + path);
    return token ? req.set('Authorization', 'Bearer ' + token) : req;
  };
  return { grants, prisma, get };
}

const originalOwner = process.env.ADMIN_OWNER_UID;
beforeEach(() => { process.env.ADMIN_OWNER_UID = 'owner'; });
afterAll(() => {
  if (originalOwner === undefined) delete process.env.ADMIN_OWNER_UID;
  else process.env.ADMIN_OWNER_UID = originalOwner;
});

it('limits admin lookup and detail to operational fields without an email search oracle', async () => {
  const { get, prisma } = setup();
  const list = await get('/users?q=alice', 'admin');
  expect(list.status).toBe(200);
  expect(list.body.sensitive_access).toBe(false);
  expect(list.body.results[0]).toEqual({
    id: 7, user_name: 'alice', private: true, created_at: profile.created_at, updated_at: profile.updated_at,
  });
  expect(prisma.users.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { user_name: { contains: 'alice', mode: 'insensitive' } },
    select: { id: true, user_name: true, private: true, created_at: true, updated_at: true },
  }));
  const detail = await get('/users/7', 'admin');
  expect(detail.status).toBe(200);
  expect(detail.body).toEqual({ ...list.body.results[0], sensitive_access: false });
  expect(prisma.users.findUnique).toHaveBeenCalledWith(expect.objectContaining({
    select: { id: true, user_name: true, private: true, created_at: true, updated_at: true },
  }));
});

it('preserves owner identity, counts, email lookup and activity access', async () => {
  const { get, prisma } = setup();
  const list = await get('/users?q=alice@example.com', 'owner');
  expect(list.body.results[0]).toMatchObject({ email: profile.email, age: 31, tried_count: 3, badge_count: 2 });
  expect(prisma.users.findMany).toHaveBeenCalledWith(expect.objectContaining({
    where: { OR: [
      { user_name: { contains: 'alice@example.com', mode: 'insensitive' } },
      { email: { contains: 'alice@example.com', mode: 'insensitive' } },
    ] },
  }));
  const detail = await get('/users/7', 'owner');
  expect(detail.body).toMatchObject({
    sensitive_access: true, uid: profile.uid, email: profile.email, age: 31,
    notification_count: 4, counts: profile._count,
  });
  expect(JSON.stringify(detail.body)).not.toContain('never-return');
  for (const section of ['beers', 'badges', 'friends', 'notifications']) {
    expect((await get('/users/7/' + section, 'owner')).status).toBe(200);
  }
});

it('denies all activity before querying for admins and unauthenticated callers', async () => {
  const { get, prisma } = setup();
  for (const section of ['beers', 'badges', 'friends', 'notifications']) {
    expect((await get('/users/7/' + section, 'admin')).status).toBe(403);
    expect((await get('/users/7/' + section)).status).toBe(401);
  }
  expect(prisma.users.findUnique).not.toHaveBeenCalled();
  for (const table of [prisma.user_beers, prisma.user_badges, prisma.friends, prisma.notifications]) {
    expect(table.count).not.toHaveBeenCalled();
    expect(table.findMany).not.toHaveBeenCalled();
  }
});

it('checks current grants on every request, including after revocation', async () => {
  const { get, grants } = setup();
  expect((await get('/users', 'admin')).status).toBe(200);
  grants.delete('admin');
  for (const path of ['/users', '/users/7', '/users/7/beers', '/catalog/beers']) {
    expect((await get(path, 'admin')).status).toBe(403);
  }
  expect((await get('/users')).status).toBe(401);
  expect((await get('/users', 'stranger')).status).toBe(403);
});
