import request from 'supertest';
import express from 'express';
import { readAgentSnapshot } from './agentSnapshot';
import { createAgentSnapshotRouter, parseAgentScope } from './routes/agentSnapshot';

const models = ['discovery_batches', 'beers', 'breweries', 'styles', 'categories',
  'discovery_candidates', 'discovery_decisions', 'discovery_review_intents',
  'discovery_candidate_pairs', 'discovery_import_manifests', 'discovery_manifest_events', 'artwork_assignments'];
const fixture = (identity: any = { name: 'beerpassport_agent_reader', read_only: 'on', elevated: false }) => {
  const rows: Record<string, any[]> = {
    discovery_batches: [{ id: 1, slug: 'synthetic' }],
    beers: [{ id: 1, name: 'Synthetic', archived_at: null }],
    discovery_candidates: [{ id: 2, payload: { source: 'synthetic', private: 'never-return' }, name: 'Synthetic' }],
    discovery_review_intents: [{ id: 1, candidate_id: 2, intent: { mode: 'invalid', uid: 'never-return' } }],
    discovery_import_manifests: [{ id: 'mf-1', sha256: 'hash' }],
    discovery_manifest_events: [{ id: 1, manifest_id: 'mf-1', note: JSON.stringify({
      manifest_id: 'mf-1', sha256: 'hash', dry_run: false,
      id_assignments: [{ candidate_id: 2, beer_id: 1, brewery_id: null, internal_marker: 'never-return' }],
    }) }],
  };
  const tx: any = { $queryRaw: jest.fn(async (sql: TemplateStringsArray) =>
    sql.join('').includes('agent_catalog_artwork') ? [{
      id: 4, role: 'scene', global_slot: 'global.scene.default', asset_id: 2, version_id: 2,
      version_number: 1, version_status: 'published', asset_status: 'active', status: 'published',
      variant_id: 3, variant: 'day', alpha_channel: false, has_usable_derivative: true,
    }] : [identity]) };
  for (const model of models) tx[model] = { findMany: jest.fn(async () => rows[model] || []) };
  const client = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
  return { client, tx };
};

describe('agent snapshot', () => {
  it('validates and canonicalizes explicit scope', () => {
    expect(parseAgentScope({ batches: '3,1', artwork: '1' })).toEqual({ batchIds: [1, 3], artwork: true });
    for (const query of [{ batches: '1,1' }, { batches: '-1' }, { batches: '1,' }, { artwork: 'true' },
      { batches: ['1'] }, { user: '1' }]) expect(parseAgentScope(query as any)).toBeNull();
  });

  it('projects safe fields, hashes deterministically and scopes cross-batch references', async () => {
    const { client, tx } = fixture();
    const result = await readAgentSnapshot(client, { batchIds: [1], artwork: true });
    expect(result.sha256).toBe((await readAgentSnapshot(client, { batchIds: [1], artwork: true })).sha256);
    expect(JSON.stringify(result)).not.toContain('never-return');
    expect(result.intents[0]).toMatchObject({ valid: false, value: null });
    expect(result.mappings[0].assignments).toEqual([{ candidate_id: 2, beer_id: 1, brewery_id: null }]);
    expect(tx.discovery_candidate_pairs.findMany.mock.calls[0][0]).toMatchObject({
      where: { OR: [{ batch: { id: { in: [1] } } }, { candidate: { batch_id: { in: [1] } } },
        { rival: { batch_id: { in: [1] } } }] },
    });
    expect(result.artwork[0]).toMatchObject({ global_slot: 'global.scene.default',
      version: { variants: [{ variant: 'day', has_usable_derivative: true }] } });
    expect(client.$transaction).toHaveBeenCalledWith(expect.any(Function),
      expect.objectContaining({ isolationLevel: 'RepeatableRead' }));
  });

  it.each([
    { name: 'postgres', read_only: 'on', elevated: false },
    { name: 'beerpassport_agent_reader', read_only: 'off', elevated: false },
    { name: 'beerpassport_agent_reader', read_only: 'on', elevated: true },
  ])('rejects unsafe database identity %j', async identity => {
    const { client, tx } = fixture(identity);
    await expect(readAgentSnapshot(client, { batchIds: [1], artwork: false })).rejects.toThrow('reader_unavailable');
    expect(tx.beers.findMany).not.toHaveBeenCalled();
  });

  it('requires a dedicated identity independently of Admin access and denies writes', async () => {
    const { client } = fixture();
    const app = express().use(createAgentSnapshotRouter(client, {
      uids: ['reader'], verify: async token => token === 'reader' ? { uid: 'reader' } : { uid: 'admin' },
    }));
    expect((await request(app).get('/catalog-snapshot')).status).toBe(401);
    expect((await request(app).get('/catalog-snapshot').set('Authorization', 'Bearer admin')).status).toBe(403);
    expect((await request(app).post('/catalog-snapshot').set('Authorization', 'Bearer reader')).status).toBe(405);
    expect((await request(app).get('/catalog-snapshot?artwork=yes').set('Authorization', 'Bearer reader')).status).toBe(400);
    const response = await request(app).get('/catalog-snapshot?batches=1').set('Authorization', 'Bearer reader');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('fails closed when the reader is not configured', async () => {
    const app = express().use(createAgentSnapshotRouter(null, { uids: [], verify: async () => ({ uid: 'reader' }) }));
    expect((await request(app).get('/catalog-snapshot').set('Authorization', 'Bearer reader')).status).toBe(503);
  });
});
