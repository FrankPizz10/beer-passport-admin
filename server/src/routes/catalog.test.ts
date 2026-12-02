// Catalog list routes: regression coverage for the breweries /
// categories / styles 500s. Root cause: the pinned Prisma 4.14 client
// rejects filtered relation counts - _count: { select: { beers:
// { where: ... } } } throws PrismaClientValidationError ("Expected
// either true or false" on the CountOutputType) before any SQL runs.
// The stub below reproduces that client-side validation so this suite
// fails if a filtered _count select ever comes back; the routes must
// compute the non-archived counts with groupBy instead. All Prisma
// dependencies are stubs; no database (the disposable-Postgres
// reproduction lives outside the suites).
import request from 'supertest';
import { createApp } from '../app';

const adminDeps = {
  resolveAdminAccess: async () => 'owner' as const,
  verifyIdToken: jest.fn(async () => ({ uid: 'admin-uid', user_id: 'admin-uid', admin: true })),
  findUserByUid: jest.fn(async () => ({ id: 1, uid: 'admin-uid' })),
};

const auth = (req: request.Test) => req.set('Authorization', 'Bearer <redacted>');

// Mirrors the Prisma 4.14 client validation that caused the 500s:
// any _count select entry shaped { where: ... } is invalid.
const rejectFilteredCountSelect = (args: any) => {
  const countSelect = args?.select?._count?.select;
  if (countSelect) {
    for (const value of Object.values(countSelect)) {
      if (value !== true && typeof value === 'object' && value !== null && 'where' in (value as any)) {
        throw new Error(
          'PrismaClientValidationError: Invalid value { where: ... } for field on CountOutputType. Expected either true or false.',
        );
      }
    }
  }
};

const lastMod = new Date('2026-11-20T00:00:00Z');

const makeStubPrisma = () => {
  const page = (rows: any[]) => ({
    count: jest.fn(async () => rows.length),
    findMany: jest.fn(async (args: any) => { rejectFilteredCountSelect(args); return rows; }),
    findUnique: jest.fn(async () => null),
    findFirst: jest.fn(async () => null),
  });
  return {
    $queryRaw: jest.fn(async () => []),
    beers: {
      ...page([]),
      // Grouped counts the routes ask for: only non-archived rows are
      // seeded here (1 beer for brewery 1 / category 1 / style 1).
      groupBy: jest.fn(async (args: any) => {
        if (args.by.includes('brewery_id')) return [{ brewery_id: 1, _count: { _all: 1 } }];
        if (args.by.includes('style_id')) return [{ style_id: 1, _count: { _all: 1 } }];
        if (args.by.includes('cat_id')) return [{ cat_id: 1, _count: { _all: 1 } }];
        return [];
      }),
    },
    breweries: page([{ id: 1, name: 'Seed Brewing Co', city: 'Syracuse', state: 'NY', country: 'United States', last_mod: lastMod }]),
    categories: page([{ id: 1, cat_name: 'Ale', last_mod: lastMod }]),
    styles: {
      ...page([{ id: 1, cat_id: 1, style_name: 'American IPA', last_mod: lastMod, category: { id: 1, cat_name: 'Ale' } }]),
    },
    collections: page([]),
    collection_beers: page([]),
    beverage_images: page([]),
    breweries_geocode: page([]),
    users: page([]),
    user_beers: page([]),
    user_badges: page([]),
    friends: page([]),
    notifications: page([]),
    api_keys: page([]),
  };
};

describe('catalog list routes (filtered _count regression)', () => {
  it('GET /catalog/breweries returns 200 with the non-archived beer count', async () => {
    const app = createApp({ prisma: makeStubPrisma(), ...adminDeps });
    const res = await auth(request(app).get('/admin-api/v1/catalog/breweries'));
    expect(res.status).toBe(200);
    expect(res.body.results).toHaveLength(1);
    expect(res.body.results[0]).toMatchObject({ id: 1, name: 'Seed Brewing Co', beer_count: 1, _count: { beers: 1 } });
    expect(res.body.pagination).toMatchObject({ page: 1, total_results: 1 });
  });

  it('GET /catalog/categories returns 200 with beer and style counts', async () => {
    const prisma = makeStubPrisma();
    // Styles groupBy is the second cat_id groupBy caller; distinguish
    // by the model the route queries (styles.groupBy lives on the
    // styles stub, beers.groupBy on the beers stub).
    (prisma.styles as any).groupBy = jest.fn(async () => [{ cat_id: 1, _count: { _all: 2 } }]);
    const app = createApp({ prisma, ...adminDeps });
    const res = await auth(request(app).get('/admin-api/v1/catalog/categories'));
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({
      id: 1, cat_name: 'Ale', name: 'Ale', beer_count: 1, style_count: 2, _count: { beers: 1, styles: 2 },
    });
  });

  it('GET /catalog/styles returns 200 with category ref and beer count', async () => {
    const app = createApp({ prisma: makeStubPrisma(), ...adminDeps });
    const res = await auth(request(app).get('/admin-api/v1/catalog/styles'));
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({
      id: 1, style_name: 'American IPA', name: 'American IPA', beer_count: 1, _count: { beers: 1 },
    });
    expect(res.body.results[0].category).toMatchObject({ id: 1, name: 'Ale' });
  });

  it('the stub guard itself rejects a filtered _count select (documents the failure mode)', async () => {
    const prisma = makeStubPrisma();
    await expect(
      (prisma.breweries.findMany as any)({ select: { _count: { select: { beers: { where: { archived_at: null } } } } } }),
    ).rejects.toThrow('Expected either true or false');
  });
});
