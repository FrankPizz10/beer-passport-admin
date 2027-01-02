import express from 'express';
import request from 'supertest';
import { readAgentSnapshot } from './agentSnapshot';
import { createAgentSnapshotRouter, parseAgentScope } from './routes/agentSnapshot';

const fixture = (identity: any = { name: 'beerpassport_agent_reader', read_only: 'on', elevated: false }) => {
  const models = ['discovery_batches', 'beers', 'breweries', 'styles', 'categories', 'discovery_candidates',
    'discovery_decisions', 'discovery_review_intents', 'discovery_candidate_pairs',
    'discovery_import_manifests', 'discovery_manifest_events'];
  const tx: any = { $queryRaw: jest.fn(async () => [{ session_name: identity.name, ...identity }]) };
  for (const model of models) tx[model] = { findMany: jest.fn(async () => []) };
  tx.discovery_batches.findMany.mockResolvedValue([{ id: 1 }]);
  const client = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
  return { client, tx };
};

describe('catalog only agent snapshot', () => {
  it('validates and sorts scope', () => {
    expect(parseAgentScope({ batches: '3,1', artwork: '0' })).toEqual({ batchIds: [1, 3], artwork: false });
    for (const query of [{ batches: '1,1' }, { batches: '-1' }, { batches: '1,' },
      { artwork: 'true' }, { batches: ['1'] }, { user: '1' }]) expect(parseAgentScope(query as any)).toBeNull();
  });

  it('rejects artwork without querying the database', async () => {
    const { client } = fixture();
    await expect(readAgentSnapshot(client, { batchIds: [], artwork: true })).rejects.toThrow('artwork_unavailable');
    expect(client.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'postgres', read_only: 'on', elevated: false },
    { name: 'beerpassport_agent_reader', session_name: 'postgres', read_only: 'on', elevated: false },
    { name: 'beerpassport_agent_reader', read_only: 'off', elevated: false },
    { name: 'beerpassport_agent_reader', read_only: 'on', elevated: true },
  ])('rejects unsafe database identity %j', async identity => {
    const { client, tx } = fixture(identity);
    await expect(readAgentSnapshot(client, { batchIds: [1], artwork: false })).rejects.toThrow('reader_unavailable');
    expect(tx.beers.findMany).not.toHaveBeenCalled();
  });

  it('requires a dedicated verified UID and denies mutations', async () => {
    const { client } = fixture();
    const app = express().use(createAgentSnapshotRouter(client, {
      uids: ['reader'], verify: async token => {
        if (token === 'invalid') throw new Error('invalid');
        return { uid: token };
      },
    }));
    expect((await request(app).get('/catalog-snapshot')).status).toBe(401);
    expect((await request(app).get('/catalog-snapshot').set('Authorization', 'Bearer invalid')).status).toBe(401);
    expect((await request(app).get('/catalog-snapshot').set('Authorization', 'Bearer admin')).status).toBe(403);
    expect((await request(app).post('/catalog-snapshot').set('Authorization', 'Bearer reader')).status).toBe(405);
    expect((await request(app).get('/catalog-snapshot?artwork=1').set('Authorization', 'Bearer reader')).status).toBe(400);
    const response = await request(app).get('/catalog-snapshot?batches=1&artwork=0').set('Authorization', 'Bearer reader');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.artwork).toBeNull();
  });

  it('fails closed without configuration', async () => {
    const app = express().use(createAgentSnapshotRouter(null, { uids: [], verify: async () => ({ uid: 'reader' }) }));
    expect((await request(app).get('/catalog-snapshot').set('Authorization', 'Bearer reader')).status).toBe(503);
  });
});
