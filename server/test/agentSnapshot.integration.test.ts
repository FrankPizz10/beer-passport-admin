import { PrismaClient } from '@prisma/client';
import { readAgentSnapshot } from '../src/agentSnapshot';

const run = process.env.RUN_AGENT_SNAPSHOT_DB_TESTS === '1' ? describe : describe.skip;
run('agent snapshot in disposable PostgreSQL', () => {
  let reader: PrismaClient;
  let owner: PrismaClient;
  beforeAll(() => {
    if (!process.env.AGENT_TEST_READER_URL || !process.env.AGENT_TEST_OWNER_URL) throw new Error('Disposable URLs required');
    reader = new PrismaClient({ datasources: { db: { url: process.env.AGENT_TEST_READER_URL } } });
    owner = new PrismaClient({ datasources: { db: { url: process.env.AGENT_TEST_OWNER_URL } } });
  });
  afterAll(async () => { await reader?.$disconnect(); await owner?.$disconnect(); });

  it('reads archived catalog, independent taxonomy, scoped staging and artwork without private fields', async () => {
    const result = await readAgentSnapshot(reader, { batchIds: [1], artwork: true });
    expect(result.beers).toHaveLength(2);
    expect(result.beers[1].archived_at).toBeTruthy();
    expect(result.beers[0]).toMatchObject({ cat_id: 2, style_id: 1, upc: '0012345678905' });
    expect(result.styles[0]).toMatchObject({ cat_id: 1 });
    expect(result.candidates.map((c: any) => c.id)).toEqual([1]);
    expect(result.pairs.map((p: any) => p.id)).toEqual([1, 2]);
    expect(result.intents[0]).toMatchObject({ valid: true, value: { mode: 'image_only', target_beer_id: 1 } });
    expect(result.imported_candidates.map((c: any) => c.id)).toEqual([2]);
    expect(result.mappings[0].assignments).toEqual([{ candidate_id: 1, beer_id: 1, brewery_id: 1 }]);
    expect(result.mappings[1].assignments).toEqual([{ candidate_id: 2, beer_id: 2, brewery_id: 2 }]);
    expect(result.artwork).toHaveLength(1);
    expect(JSON.stringify(result)).not.toMatch(/private-fixture-uid|secret-fixture/);
    expect((await readAgentSnapshot(reader, { batchIds: [1], artwork: true })).sha256).toBe(result.sha256);
  });

  it('rejects an owner connection and unknown batches', async () => {
    await expect(readAgentSnapshot(owner, { batchIds: [1], artwork: false })).rejects.toThrow('reader_unavailable');
    await expect(readAgentSnapshot(reader, { batchIds: [99], artwork: false })).rejects.toThrow('scope_not_found');
  });

  it('cannot read private tables or write even with a read-write transaction', async () => {
    await expect(reader.$queryRaw`SELECT * FROM users`).rejects.toThrow();
    await expect(reader.$transaction(async tx => {
      await tx.$executeRawUnsafe('SET TRANSACTION READ WRITE');
      await tx.$executeRawUnsafe("UPDATE beers SET name = 'changed' WHERE id = 1");
    })).rejects.toThrow();
  });
});
