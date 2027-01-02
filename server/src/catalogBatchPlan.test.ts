import { BatchPolicy, BatchSnapshot, planCatalogBatch, ResearchInput } from './catalogBatchPlan';
import { canonicalStringify, sha256Hex } from './discoveryManifestCore';

const payloadHash = 'a'.repeat(64);
const sign = (s: BatchSnapshot): BatchSnapshot => {
  const { sha256: _old, ...wire } = s;
  return { ...wire, sha256: sha256Hex(canonicalStringify(wire)) };
};
const fixture = () => {
  const snapshot = sign({
    version: 'agent-catalog-snapshot/1', sha256: '', scope: { batchIds: [1] },
    breweries: [{ id: 10, name: 'Harbor Brewing', archived_at: null }],
    beers: [], styles: [{ id: 20, style_name: 'IPA', cat_id: 30, archived_at: null }],
    categories: [{ id: 30, archived_at: null }],
    candidates: [{ id: 1, batch_id: 1, name: 'Harbor Light', brewery_name: 'Harbor Brewing',
      source: 'test', source_record_id: 'one', payload_sha256: payloadHash, review_status: 'pending' }],
    imported_candidates: [], decisions: [], intents: [], pairs: [], mappings: [],
    identity_evidence: { source_mappings: [], coverage: { source_mappings: { status: 'complete' } } },
  });
  const research: ResearchInput = { snapshot_sha256: snapshot.sha256, claims: [
    { candidate_id: 1, payload_sha256: payloadHash, producer_id: 10, name: 'Harbor Light',
      style_id: 20, abv: 5, source_url: 'https://harbor.example/beer/light' },
  ] };
  const policy: BatchPolicy = { version: 'test/1', producers: [{ producer_id: 10, hosts: ['harbor.example'] }] };
  return { snapshot, research, policy };
};
const resign = (f: ReturnType<typeof fixture>) => {
  f.snapshot = sign(f.snapshot);
  f.research.snapshot_sha256 = f.snapshot.sha256;
};

describe('offline catalog batch planning', () => {
  test('prepares deterministic, non-authorizing proposals without mutation', () => {
    const { snapshot, research, policy } = fixture();
    const before = JSON.stringify(snapshot);
    const plan = planCatalogBatch(snapshot, research, policy);
    expect(plan.counts).toEqual({ reviewed: 1, ready: 1, held: 0 });
    expect(plan.records[0].proposal).toMatchObject({ brewery_id: 10, style_id: 20, category_id: 30, artwork: 'none' });
    expect(plan.scope.global_staging_complete).toBe(false);
    expect(planCatalogBatch(snapshot, research, policy)).toEqual(plan);
    expect(JSON.stringify(snapshot)).toBe(before);
  });
  test('rejects tampered snapshots and stale research scope', () => {
    const { snapshot, research, policy } = fixture();
    snapshot.candidates[0].name = 'Changed';
    expect(() => planCatalogBatch(snapshot, research, policy)).toThrow('digest');
    expect(() => planCatalogBatch(sign(snapshot), research, policy)).toThrow('Research snapshot');
  });
  test('holds untrusted hosts, stale evidence and invalid ABV', () => {
    const { snapshot, research, policy } = fixture();
    research.claims[0].source_url = 'https://harbor.example.evil.test/beer';
    research.claims[0].payload_sha256 = 'b'.repeat(64);
    research.claims[0].abv = 101;
    expect(planCatalogBatch(snapshot, research, policy).records[0].reasons)
      .toEqual(expect.arrayContaining(['producer_or_source_unverified', 'missing_or_stale_research', 'invalid_abv']));
  });
  test('holds catalog rivals, including archived records', () => {
    const f = fixture();
    f.snapshot.beers.push({ id: 99, name: 'Harbor Light', brewery_id: 10, archived_at: '2020-01-01' });
    resign(f);
    expect(planCatalogBatch(f.snapshot, f.research, f.policy).records[0])
      .toMatchObject({ outcome: 'hold', catalog_rival_ids: [99], proposal: null });
  });
  test('checks documented producer-scoped product aliases', () => {
    const f = fixture();
    f.snapshot.beers.push({ id: 99, name: 'Old Harbor', brewery_id: 10, archived_at: null });
    f.policy.product_aliases = [{ producer_id: 10, name: 'Harbor Light', aliases: ['Old Harbor'],
      source_url: 'https://harbor.example/history' }];
    resign(f);
    expect(planCatalogBatch(f.snapshot, f.research, f.policy).records[0])
      .toMatchObject({ outcome: 'hold', catalog_rival_ids: [99] });
  });
  test('holds staged rivals and unresolved pairs even outside the page', () => {
    const f = fixture();
    f.snapshot.candidates.push({ ...f.snapshot.candidates[0], id: 2, source_record_id: 'two' });
    f.snapshot.pairs.push({ id: 3, candidate_id: 1, candidate_id_b: 2, status: 'pending' });
    resign(f);
    const plan = planCatalogBatch(f.snapshot, f.research, f.policy, 1);
    expect(plan.records[0].reasons).toEqual(expect.arrayContaining(['unresolved_pair', 'possible_staged_match']));
    expect(plan.records[0].staged_rival_ids).toEqual([2]);
    expect(planCatalogBatch(f.snapshot, f.research, f.policy, 1, 1).records[0].candidate_id).toBe(2);
  });
  test('holds incomplete import mapping coverage and archived taxonomy', () => {
    const f = fixture();
    f.snapshot.identity_evidence.coverage.source_mappings.status = 'partial';
    f.snapshot.styles[0].archived_at = '2020-01-01';
    resign(f);
    expect(planCatalogBatch(f.snapshot, f.research, f.policy).records[0].reasons)
      .toEqual(expect.arrayContaining(['source_mapping_coverage_incomplete', 'taxonomy_unresolved']));
  });
  test('rejects duplicate claims and unbounded pages', () => {
    const { snapshot, research, policy } = fixture();
    expect(() => planCatalogBatch(snapshot, research, policy, 1001)).toThrow('Limit');
    research.claims.push(research.claims[0]);
    expect(() => planCatalogBatch(snapshot, research, policy)).toThrow('Duplicate');
  });
});
