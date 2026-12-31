// Safe, advisory projections. Raw payloads and review notes never leave the reader.
import { canonicalStringify } from './discoveryManifestCore';

type Row = Record<string, any>;
type AliasRecord = {
  name: string; producer_id: number; source: string; evidence_ref: string; reviewed: boolean;
};
// Only an explicitly reviewed, snapshot-consistent registry may supply these.
// No such registry is configured by the current route.
export type ReviewedAliasSection = { rows: AliasRecord[]; complete: boolean };

const boundedText = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max &&
  !/[\u0000-\u001f\u007f]/.test(v) && !/:\/\//.test(v) ? v : null;
const positiveId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const sha = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const producerFields = ['producer_name', 'producer_city', 'producer_country', 'producer_domain', 'source_producer_id'] as const;
const originSignals = new Set([
  'manufacturing', 'country_of_origin', 'p495', 'manufacturer_origin', 'sales_country',
  'us_retailer', 'us_distributor', 'ttb_cola', 'wikidata_country_p495_else_p17',
  'off_manufacturing_places', 'off_origins_tags', 'off_countries_tags_sales_country',
]);

export function projectIdentityEvidence(
  candidates: Row[], imported: Row[], mappings: Row[], producerIds: Set<number>,
  aliases: ReviewedAliasSection | null = null,
) {
  const byId = new Map([...imported, ...candidates].map(c => [c.id, c]));
  const producer_evidence = candidates.map(c => {
    const payload = c.payload && typeof c.payload === 'object' && !Array.isArray(c.payload) ? c.payload : {};
    const claims = producerFields.flatMap(field => {
      const value = boundedText(payload[field], field === 'producer_domain' ? 253 : 320);
      if (!value || (field === 'producer_domain' && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(value))) return [];
      return [{ field, value, provenance: 'candidate_payload' as const }];
    });
    const evidence = Array.isArray(c.origin_evidence) ? c.origin_evidence : [];
    const origin_evidence = evidence.slice(0, 32).flatMap((e: any) => {
      const signal = boundedText(e?.signal, 80), value = boundedText(e?.value, 255);
      return signal && value && originSignals.has(signal) ? [{ signal, value }] : [];
    });
    return { candidate_id: c.id, source: c.source, source_record_id: c.source_record_id,
      payload_sha256: c.payload_sha256, verified: false, claims, origin_evidence };
  });
  const reviewed_aliases: AliasRecord[] = [];
  let invalidAlias = false;
  for (const a of aliases?.rows || []) {
    if (a.reviewed !== true || !positiveId(a.producer_id) || !producerIds.has(a.producer_id) ||
        !boundedText(a.name, 255) || !boundedText(a.source, 120) || !boundedText(a.evidence_ref, 320)) {
      invalidAlias = true;
      continue;
    }
    reviewed_aliases.push({ name: a.name, producer_id: a.producer_id, source: a.source,
      evidence_ref: a.evidence_ref, reviewed: true });
  }
  reviewed_aliases.sort((a, b) => canonicalStringify(a) < canonicalStringify(b) ? -1 :
    canonicalStringify(a) > canonicalStringify(b) ? 1 : 0);
  const source_mappings: Array<{ source: string; source_record_id: string; payload_sha256: string;
    candidate_id: number; beer_id: number; provenance: string }> = [];
  let incompleteMappings = false;
  const add = (c: Row | undefined, beerId: unknown, provenance: string) => {
    if (source_mappings.length >= 100000) throw new Error('scope_too_large');
    if (!c || !boundedText(c.source, 120) || !boundedText(c.source_record_id, 320) ||
        !sha(c.payload_sha256) || !positiveId(c.id) || !positiveId(beerId)) {
      incompleteMappings = true;
      return;
    }
    source_mappings.push({ source: c.source, source_record_id: c.source_record_id,
      payload_sha256: c.payload_sha256, candidate_id: c.id, beer_id: beerId, provenance });
  };
  for (const c of imported) add(c, c.matched_beer_id, 'imported_candidate');
  for (const m of mappings) {
    if (m.valid !== true) { incompleteMappings = true; continue; }
    for (const a of m.assignments || []) add(byId.get(a.candidate_id), a.beer_id, 'manifest_assignment');
  }
  source_mappings.sort((a, b) => a.candidate_id - b.candidate_id || a.beer_id - b.beer_id ||
    (a.provenance < b.provenance ? -1 : a.provenance > b.provenance ? 1 : 0));
  const coverage = {
    producer_evidence: { status: 'partial', scope: 'selected_candidates' },
    reviewed_aliases: { status: !aliases ? 'unavailable' : aliases.complete && !invalidAlias ? 'complete' : 'partial',
      scope: 'reviewed_registry' },
    source_mappings: { status: incompleteMappings ? 'partial' : 'complete', scope: 'imported_history_only' },
    staging: { status: 'partial', scope: 'selected_batches_and_global_imports' },
  };
  return { producer_evidence, reviewed_aliases, source_mappings, coverage };
}
