import { projectIdentityEvidence } from './agentIdentityEvidence';

const cases = require('../test/fixtures/agent-snapshot/alias-consumer-cases.json');
describe('agent identity projections', () => {
  it('projects only explicitly reviewed aliases with existing producer IDs and evidence', () => {
    const aliases = cases.map(({ name, producer_id, source, evidence_ref, reviewed }: any) =>
      ({ name, producer_id, source, evidence_ref, reviewed }));
    const result = projectIdentityEvidence([], [], [], new Set([1]), { rows: aliases, complete: false });
    expect(result.reviewed_aliases).toHaveLength(3);
    expect(result.reviewed_aliases.every(a => a.reviewed && a.name === 'Cafe House')).toBe(true);
    expect(result.coverage.reviewed_aliases.status).toBe('partial');
    expect(projectIdentityEvidence([], [], [], new Set()).coverage.reviewed_aliases.status).toBe('unavailable');
    expect(projectIdentityEvidence([], [], [], new Set(), { rows: [aliases[0]], complete: true })
      .reviewed_aliases).toEqual([]);
  });

  it('bounds explicit unverified claims and never returns raw payload or URLs', () => {
    const c = { id: 1, source: 'test', source_record_id: 'x', payload_sha256: 'a'.repeat(64),
      payload: { producer_city: 'Austin', producer_country: 'US', producer_domain: 'https://private.invalid',
        private_marker: 'excluded-fixture-marker' }, origin_evidence: [
        { signal: 'manufacturing', value: 'US', private: 'excluded-fixture-marker' },
        { signal: 'unknown', value: 'excluded-fixture-marker' },
      ] };
    const result = projectIdentityEvidence([c], [], [], new Set());
    expect(result.producer_evidence[0]).toMatchObject({ verified: false, claims: [
      { field: 'producer_city', value: 'Austin' }, { field: 'producer_country', value: 'US' },
    ], origin_evidence: [{ signal: 'manufacturing', value: 'US' }] });
    expect(JSON.stringify(result)).not.toMatch(/excluded-fixture-marker|https:/);
    expect(result.coverage.producer_evidence.status).toBe('partial');
  });

  it('preserves conflicting mappings and marks invalid history partial', () => {
    const imported = [{ id: 2, source: 'test', source_record_id: 'x', payload_sha256: 'a'.repeat(64), matched_beer_id: 11 }];
    const mappings = [{ valid: true, assignments: [{ candidate_id: 2, beer_id: 12 }] }, { valid: false, assignments: [] }];
    const result = projectIdentityEvidence([], imported, mappings, new Set([1]));
    expect(result.source_mappings.map(m => m.beer_id)).toEqual([11, 12]);
    expect(result.coverage.source_mappings.status).toBe('partial');
    expect(result.coverage.staging.status).toBe('partial');
  });
});
