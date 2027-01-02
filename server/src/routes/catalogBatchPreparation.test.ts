import express from 'express';
import request from 'supertest';
import { createCatalogBatchPreparationRouter, validateBatchPlan } from './catalogBatchPreparation';
import { canonicalStringify, payloadSha256, sha256Hex } from '../discoveryManifestCore';

const sign = (content: any) => ({ ...content, sha256: sha256Hex(canonicalStringify(content)) });
const payload = { name: 'Harbor Light' };
const plan = () => sign({
  version: 'catalog-batch-plan/1', snapshot_sha256: 'a'.repeat(64),
  policy_sha256: 'b'.repeat(64), research_sha256: 'c'.repeat(64), scope: { batchIds: [1] },
  records: [{ candidate_id: 7, payload_sha256: payloadSha256(payload), outcome: 'ready_for_batch_review',
    reasons: [], catalog_rival_ids: [], staged_rival_ids: [],
    proposal: { name: 'Harbor Light', brewery_id: 10, style_id: 20, category_id: 30,
      abv: 5, source_url: 'https://harbor.example/light', artwork: 'none' } }],
});
const setup = () => {
  const candidate = { id: 7, batch_id: 1, name: 'Harbor Light', brewery_name: 'Harbor Brewing',
    payload, review_status: 'pending', matched_beer_id: null, duplicate_of_candidate_id: null,
    style: null, abv: null, ibu: null, barcode: null, description: null, source: 'test', source_record_id: 'one' };
  const read = {
    breweries: { findMany: async () => [{ id: 10, name: 'Harbor Brewing', archived_at: null }] },
    styles: { findMany: async () => [{ id: 20, style_name: 'IPA', cat_id: 30, archived_at: null }] },
    categories: { findMany: async () => [{ id: 30, archived_at: null }] },
    beers: { findMany: async () => [] },
  };
  const tx = {
    $queryRaw: jest.fn(async () => [{ id: 7 }]),
    discovery_candidates: {
      findMany: jest.fn(async (args: any) => args.where.review_status ? [] : [candidate]),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    discovery_candidate_pairs: { findMany: async () => [] },
    discovery_decisions: { findMany: async () => [], create: jest.fn(async () => ({})) },
    discovery_review_intents: { findMany: async () => [], create: jest.fn(async () => ({})) },
  };
  const write = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => { res.locals.user = { id: 4 }; res.locals.firebaseUid = 'test-uid'; next(); });
  app.use(createCatalogBatchPreparationRouter(read, write));
  return { app, tx, write, candidate };
};
describe('catalog batch preparation', () => {
  const original = process.env.CATALOG_BATCH_PREPARER_USER_IDS;
  afterEach(() => {
    if (original === undefined) delete process.env.CATALOG_BATCH_PREPARER_USER_IDS;
    else process.env.CATALOG_BATCH_PREPARER_USER_IDS = original;
  });
  it('rejects tampered plans, duplicate IDs and wrong batch scope', () => {
    const p = plan();
    p.records[0].proposal.name = 'Changed';
    expect(() => validateBatchPlan(p, 1)).toThrow();
    expect(() => validateBatchPlan(plan(), 2)).toThrow();
    const { sha256: _, ...content } = plan();
    content.records.push(content.records[0]);
    expect(() => validateBatchPlan(sign(content), 1)).toThrow();
  });
  it('fails closed without the preparer allowlist', async () => {
    delete process.env.CATALOG_BATCH_PREPARER_USER_IDS;
    const { app, write } = setup();
    await request(app).post('/discovery/batches/1/prepare-catalog').send({ plan: plan() }).expect(403);
    expect(write.$transaction).not.toHaveBeenCalled();
  });
  it('records a reviewed intent and hash-bound selection for an allowed user', async () => {
    process.env.CATALOG_BATCH_PREPARER_USER_IDS = '4';
    const { app, tx } = setup();
    const p = plan();
    const response = await request(app).post('/discovery/batches/1/prepare-catalog').send({ plan: p }).expect(201);
    expect(response.body.selected_ids).toEqual([7]);
    expect(tx.discovery_review_intents.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ intent: { mode: 'new_beer', beer: {
        name: 'Harbor Light', brewery_name: 'Harbor Brewing', style: 'IPA', abv: 5,
        ibu: null, barcode: null, description: null,
      } } }),
    }));
    expect(tx.discovery_decisions.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ note: 'catalog-batch-plan:' + p.sha256, decided_by: 4 }),
    }));
    expect(JSON.stringify(response.body)).not.toContain('test-uid');
  });
  it('refuses stale candidate payloads before any writes', async () => {
    process.env.CATALOG_BATCH_PREPARER_USER_IDS = '4';
    const { app, tx, candidate } = setup();
    candidate.payload = { name: 'Changed' };
    await request(app).post('/discovery/batches/1/prepare-catalog').send({ plan: plan() }).expect(409);
    expect(tx.discovery_review_intents.create).not.toHaveBeenCalled();
    expect(tx.discovery_decisions.create).not.toHaveBeenCalled();
  });
});
