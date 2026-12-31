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
    expect(result.identity_evidence.producer_evidence[0]).toMatchObject({
      candidate_id: 1, verified: false,
      claims: [{ field: 'producer_city', value: 'Test City' }, { field: 'producer_country', value: 'US' }],
      origin_evidence: [{ signal: 'manufacturing', value: 'US' }],
    });
    expect(result.identity_evidence.reviewed_aliases).toEqual([]);
    expect(result.identity_evidence.coverage.reviewed_aliases.status).toBe('unavailable');
    expect(result.identity_evidence.coverage.staging.status).toBe('partial');
    expect(result.identity_evidence.source_mappings.map((m: { beer_id: number }) => m.beer_id)).toEqual([1, 2, 2]);
    expect(result.artwork).toHaveLength(5);
    expect(JSON.stringify(result)).not.toMatch(/private-fixture-uid|secret-fixture/);
    expect((await readAgentSnapshot(reader, { batchIds: [1], artwork: true })).sha256).toBe(result.sha256);
  });

  // Mirror the Server's published-pin precedence and theme order to verify
  // that the exported metadata is sufficient for AG1's local explanation.
  const resolve = (pins: any[], role: string, theme: 'day' | 'night') => {
    const slot = role === 'scene' ? 'global.scene.default' : 'global.glassware.default';
    const order = [
      ...pins.filter(p => p.role === role && p.beer_id === 1),
      ...pins.filter(p => p.role === role && p.style_id === 1),
      ...pins.filter(p => p.role === role && p.category_id === 2),
      ...pins.filter(p => p.role === role && p.global_slot === slot),
    ];
    for (const pin of order) {
      if (pin.status !== 'published') continue;
      const names = [theme, ...(role === 'glassware' ? ['transparent'] : []), theme === 'day' ? 'night' : 'day'];
      for (const name of names) {
        const variant = pin.version.variants.find((v: any) => v.variant === name && v.has_usable_derivative);
        if (variant) return { id: pin.id, variant: name };
      }
    }
    return null;
  };

  it('explains global inheritance, withdrawn pins and missing or unusable variants', async () => {
    const result = await readAgentSnapshot(reader, { batchIds: [], artwork: true });
    expect(result.artwork_policy_version).toBe('catalog-artwork-resolution/1');
    expect(result.artwork.find((p: any) => p.id === 1).version.variants[0].has_usable_derivative).toBe(false);
    expect(result.artwork.find((p: any) => p.id === 4).status).toBe('withdrawn');
    expect(resolve(result.artwork, 'scene', 'day')).toEqual({ id: 2, variant: 'day' });
    expect(resolve(result.artwork, 'scene', 'night')).toEqual({ id: 2, variant: 'day' });
    expect(resolve(result.artwork, 'glassware', 'night')).toEqual({ id: 3, variant: 'transparent' });
    expect(JSON.stringify(result)).not.toMatch(/storage_ref|artwork\/assets|https?:\/\//);
    await expect(reader.$queryRaw`SELECT storage_ref FROM artwork_derivatives`).rejects.toThrow();
  });

  it('changes the digest when relevant artwork metadata changes', async () => {
    const scope = { batchIds: [], artwork: true };
    const before = await readAgentSnapshot(reader, scope);
    try {
      await owner.artwork_derivatives.update({ where: { id: 2 }, data: { storage_ref: 'invalid-fixture-reference' } });
      const changed = await readAgentSnapshot(reader, scope);
      expect(changed.sha256).not.toBe(before.sha256);
      expect(resolve(changed.artwork, 'scene', 'night')).toBeNull();
    } finally {
      const ref = 'artwork/assets/2/versions/2/derivatives/day/beer_scene/10/' + 'b'.repeat(64);
      await owner.artwork_derivatives.update({ where: { id: 2 }, data: { storage_ref: ref } });
    }
    expect((await readAgentSnapshot(reader, scope)).sha256).toBe(before.sha256);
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
