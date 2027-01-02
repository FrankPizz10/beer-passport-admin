import { PrismaClient } from '@prisma/client';
import { readAgentSnapshot } from '../src/agentSnapshot';
import { canonicalStringify, sha256Hex } from '../src/discoveryManifestCore';

const run = process.env.RUN_AGENT_CATALOG_DB_TESTS === '1' ? describe : describe.skip;
run('catalog reader on the production migration baseline', () => {
  let reader: PrismaClient;
  let owner: PrismaClient;
  beforeAll(() => {
    if (!process.env.AGENT_TEST_READER_URL || !process.env.AGENT_TEST_OWNER_URL) throw new Error('Disposable URLs required');
    reader = new PrismaClient({ datasources: { db: { url: process.env.AGENT_TEST_READER_URL } } });
    owner = new PrismaClient({ datasources: { db: { url: process.env.AGENT_TEST_OWNER_URL } } });
  });
  afterAll(async () => { await reader?.$disconnect(); await owner?.$disconnect(); });

  it('returns archived rivals, imported mappings and cross-batch pairs with a stable digest', async () => {
    const scope = { batchIds: [1], artwork: false };
    const snapshot = await readAgentSnapshot(reader, scope);
    expect(snapshot.beers).toHaveLength(2);
    expect(snapshot.beers[1].archived_at).toBeTruthy();
    expect(snapshot.beers[0]).toMatchObject({ cat_id: 2, style_id: 1, upc: '0012345678905' });
    expect(snapshot.styles[0]).toMatchObject({ cat_id: 1, archived_at: expect.any(String) });
    expect(snapshot.candidates.map((c: any) => c.id)).toEqual([1]);
    expect(snapshot.pairs.map((p: any) => p.id)).toEqual([1, 2]);
    expect(snapshot.imported_candidates.map((c: any) => c.id)).toEqual([2]);
    expect(snapshot.mappings.map((m: any) => m.assignments[0].beer_id)).toEqual([1, 2]);
    expect(snapshot.identity_evidence.source_mappings.map((m: any) => m.beer_id)).toEqual([1, 2, 2]);
    expect(snapshot.artwork).toBeNull();
    expect(snapshot.artwork_policy_version).toBeNull();
    expect(JSON.stringify(snapshot)).not.toMatch(/private-fixture-uid|secret-fixture/);
    const { sha256, ...data } = snapshot;
    expect(sha256Hex(canonicalStringify(data))).toBe(sha256);
    expect((await readAgentSnapshot(reader, scope)).sha256).toBe(sha256);
    expect(sha256Hex(canonicalStringify({ ...data, beers: [] }))).not.toBe(sha256);
  });

  it('rejects artwork, unknown batches and non-reader identities', async () => {
    await expect(readAgentSnapshot(reader, { batchIds: [], artwork: true })).rejects.toThrow('artwork_unavailable');
    await expect(readAgentSnapshot(reader, { batchIds: [99], artwork: false })).rejects.toThrow('scope_not_found');
    await expect(readAgentSnapshot(owner, { batchIds: [], artwork: false })).rejects.toThrow('reader_unavailable');
  });

  it('denies private data and writes even after requesting a read-write transaction', async () => {
    await expect(reader.$queryRaw`SELECT * FROM users`).rejects.toThrow();
    await expect(reader.$queryRaw`SELECT source_url FROM discovery_candidates`).rejects.toThrow();
    await expect(reader.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ WRITE');
      await tx.$executeRawUnsafe("UPDATE beers SET name = 'changed' WHERE id = 1");
    })).rejects.toThrow();
  });
});
