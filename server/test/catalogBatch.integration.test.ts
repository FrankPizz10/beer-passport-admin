// Opt-in rehearsal against a newly created, disposable local PostgreSQL database.
// Never point this test at a shared database. It creates fixtures and imports a beer.
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createPostgresAdapter } from '../src/prismaAdapter';
import { createApp } from '../src/app';
import { canonicalStringify, payloadSha256, sha256Hex } from '../src/discoveryManifestCore';
import { planCatalogBatch } from '../src/catalogBatchPlan';
import { runImport } from '../scripts/import-discovery-manifest';

const run = process.env.RUN_CATALOG_BATCH_DB_TESTS === '1' ? describe : describe.skip;

run('catalog batch disposable PostgreSQL rehearsal', () => {
  let db: PrismaClient;
  let originalPreparer: string | undefined;
  beforeAll(() => {
    const raw = process.env.CATALOG_BATCH_TEST_DATABASE_URL || '';
    const url = new URL(raw);
    if (url.protocol !== 'postgresql:' || url.hostname !== '127.0.0.1' || url.search || url.hash || !url.port ||
        !new RegExp('^/bp_catalog_batch_test_[a-z0-9_]+$').test(url.pathname)) {
      throw new Error('A dedicated local catalog batch test database is required.');
    }
    db = new PrismaClient({ adapter: createPostgresAdapter(raw) });
    originalPreparer = process.env.CATALOG_BATCH_PREPARER_USER_IDS;
  });
  afterAll(async () => {
    if (originalPreparer === undefined) delete process.env.CATALOG_BATCH_PREPARER_USER_IDS;
    else process.env.CATALOG_BATCH_PREPARER_USER_IDS = originalPreparer;
    await db?.$disconnect();
  });
  test('prepares, approves and imports an entity without fetching or writing images', async () => {
    const user = await db.users.create({ data: { uid: 'batch-test', age: 30,
      email: 'batch-test@example.test', user_name: 'Batch Test' } });
    const brewery = await db.breweries.create({ data: { name: 'Harbor Brewing', descript: '' } });
    const category = await db.categories.create({ data: { cat_name: 'Ale' } });
    const style = await db.styles.create({ data: { style_name: 'IPA', cat_id: category.id } });
    const batch = await db.discovery_batches.create({ data: { slug: 'batch-test', source: 'test',
      manifest: {}, bundle_sha256: 'a'.repeat(64), candidates_sha256: 'b'.repeat(64), record_count: 1 } });
    const payload = { name: 'Harbor Light', brewery_name: brewery.name, style: style.style_name };
    const candidate = await db.discovery_candidates.create({ data: { batch_id: batch.id,
      candidate_key: 'test:one', payload, ...payload, source: 'test', source_record_id: 'one',
      normalized_name: 'harbor light', normalized_brewery: 'harbor brewing',
      image_url: 'https://untrusted.example/old-photo.png' } });
    const hash = payloadSha256(payload);
    const wire = { version: 'agent-catalog-snapshot/1', scope: { batchIds: [batch.id] },
      beers: [], breweries: [{ id: brewery.id, name: brewery.name, archived_at: null }],
      styles: [{ id: style.id, style_name: style.style_name, cat_id: category.id, archived_at: null }],
      categories: [{ id: category.id, archived_at: null }],
      candidates: [{ id: candidate.id, batch_id: batch.id, ...payload, source: 'test',
        source_record_id: 'one', payload_sha256: hash, review_status: 'pending' }],
      imported_candidates: [], decisions: [], intents: [], pairs: [], mappings: [],
      identity_evidence: { source_mappings: [], coverage: { source_mappings: { status: 'complete' } } } };
    const snapshot = { ...wire, sha256: sha256Hex(canonicalStringify(wire)) };
    const plan = planCatalogBatch(snapshot, { snapshot_sha256: snapshot.sha256, claims: [{
      candidate_id: candidate.id, payload_sha256: hash, producer_id: brewery.id, name: payload.name,
      style_id: style.id, abv: 5, source_url: 'https://harbor.example/harbor-light',
    }] }, { version: 'test/1', producers: [{ producer_id: brewery.id, hosts: ['harbor.example'] }] });
    process.env.CATALOG_BATCH_PREPARER_USER_IDS = String(user.id);
    const app = createApp({ prisma: db, discoveryWritePrisma: db, writePrisma: null,
      presignGetUrl: null, verifyIdToken: async () => ({ uid: user.uid }),
      findUserByUid: async () => user, resolveAdminAccess: async () => 'owner',
      discoveryManifestApproverIds: [user.id] } as any);
    const post = (path: string) => request(app).post('/admin-api/v1' + path).set('Authorization', 'Bearer test');
    const prep = await post('/discovery/batches/' + batch.id + '/prepare-catalog').send({ plan });
    expect(prep.status).toBe(201);
    expect(prep.body.selected_ids).toEqual([candidate.id]);
    const repeat = await post('/discovery/batches/' + batch.id + '/prepare-catalog').send({ plan });
    expect(repeat.status).toBe(409);
    const built = await post('/discovery/batches/' + batch.id + '/manifests').send({
      entity_only: true, batch_plan_sha256: plan.sha256, candidate_ids: [candidate.id],
    });
    expect(built.status).toBe(201);
    const approved = await post('/discovery/manifests/' + built.body.id + '/approve').send({ sha256: built.body.sha256 });
    expect(approved.status).toBe(200);
    const report = await runImport(db, { manifestId: built.body.id, expectedSha256: built.body.sha256 }, {
      fetchImage: async () => { throw new Error('Unexpected image fetch'); },
    });
    expect(report).toBeDefined();
    expect(await db.beers.count({ where: { name: payload.name, brewery_id: brewery.id } })).toBe(1);
    expect(await db.beverage_images.count()).toBe(0);
  });
});
