import { canonicalStringify, sha256Hex } from './discoveryManifestCore';
import { normalizeBeerName, normalizeBreweryName } from './discoveryMatchCore';
import { isPossibleBeerRival } from './catalogBatchRivals';

// Offline preparation only. The output cannot authorize a selection or import.
type Row = Record<string, any>;
export type ProducerPolicy = { producer_id: number; hosts: string[] };
export type BatchPolicy = { version: string; producers: ProducerPolicy[];
  product_aliases?: Array<{ producer_id: number; name: string; aliases: string[]; source_url: string }> };
export type ResearchClaim = {
  candidate_id: number; payload_sha256: string; producer_id: number;
  name: string; style_id: number; abv: number | null; source_url: string;
};
export type ResearchInput = { snapshot_sha256: string; claims: ResearchClaim[] };
export type BatchSnapshot = {
  version: string; sha256: string; scope: { batchIds: number[] };
  beers: Row[]; breweries: Row[]; styles: Row[]; categories: Row[];
  candidates: Row[]; imported_candidates: Row[]; decisions: Row[]; intents: Row[];
  pairs: Row[]; mappings: Row[]; identity_evidence: Row;
};

const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 600;
const active = (r: Row | undefined) => !!r && r.archived_at == null;
const uniqueIndex = (rows: Row[]) => {
  if (!Array.isArray(rows)) throw new Error('Invalid snapshot rows');
  const index = new Map<number, Row>();
  for (const r of rows) {
    if (!r || !positive(r.id) || index.has(r.id)) throw new Error('Invalid or duplicate snapshot ID');
    index.set(r.id, r);
  }
  return index;
};
const validHost = (url: unknown, hosts: string[]) => {
  if (typeof url !== 'string' || !Array.isArray(hosts)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      hosts.some(h => typeof h === 'string' && h.toLowerCase() === u.hostname);
  } catch { return false; }
};
const gtin = (v: unknown): string | null => {
  if (typeof v !== 'string' || !/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(v) || /^0+$/.test(v)) return null;
  let sum = 0;
  for (let i = v.length - 2, weight = 3; i >= 0; i--, weight = 4 - weight) sum += Number(v[i]) * weight;
  return (10 - sum % 10) % 10 === Number(v[v.length - 1]) ? v.padStart(14, '0') : null;
};

export function planCatalogBatch(snapshot: BatchSnapshot, research: ResearchInput, policy: BatchPolicy,
  limit = 100, afterId = 0, candidateIds?: number[]) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('Limit must be 1–1000');
  if (!Number.isSafeInteger(afterId) || afterId < 0) throw new Error('Invalid cursor');
  if (!snapshot || snapshot.version !== 'agent-catalog-snapshot/1' || !hash(snapshot.sha256)) throw new Error('Invalid snapshot');
  const { sha256, ...wire } = snapshot;
  if (sha256Hex(canonicalStringify(wire)) !== sha256) throw new Error('Snapshot digest mismatch');
  if (!research || research.snapshot_sha256 !== sha256 || !Array.isArray(research.claims)) throw new Error('Research snapshot mismatch');
  if (!policy || !text(policy.version) || !Array.isArray(policy.producers)) throw new Error('Invalid policy');
  if (!Array.isArray(snapshot.scope?.batchIds) || !snapshot.scope.batchIds.length ||
      !snapshot.scope.batchIds.every(positive)) throw new Error('Explicit batch scope required');
  const breweries = uniqueIndex(snapshot.breweries);
  const beers = uniqueIndex(snapshot.beers);
  const styles = uniqueIndex(snapshot.styles);
  const categories = uniqueIndex(snapshot.categories);
  const candidates = uniqueIndex(snapshot.candidates);
  for (const rows of [snapshot.imported_candidates, snapshot.decisions, snapshot.intents, snapshot.pairs, snapshot.mappings]) {
    if (!Array.isArray(rows)) throw new Error('Missing snapshot section');
  }
  const hosts = new Map<number, string[]>();
  for (const p of policy.producers) {
    if (!p || !positive(p.producer_id) || hosts.has(p.producer_id) || !Array.isArray(p.hosts)) throw new Error('Invalid producer policy');
    hosts.set(p.producer_id, p.hosts);
  }
  const claims = new Map<number, ResearchClaim>();
  const aliases = policy.product_aliases || [];
  if (!Array.isArray(aliases) || aliases.some(a => !a || !positive(a.producer_id) || !text(a.name) ||
      !Array.isArray(a.aliases) || !a.aliases.every(text) || typeof a.source_url !== 'string' ||
      !a.source_url.startsWith('https://'))) throw new Error('Invalid product alias policy');
  for (const c of research.claims) {
    if (!c || !positive(c.candidate_id) || claims.has(c.candidate_id)) throw new Error('Duplicate or invalid research claim');
    claims.set(c.candidate_id, c);
  }
  const byProducerName = new Map<string, Row[]>();
  for (const p of breweries.values()) {
    const key = normalizeBreweryName(String(p.name || ''));
    byProducerName.set(key, [...(byProducerName.get(key) || []), p]);
  }
  const beersByProducer = new Map<number, Row[]>();
  const codes = new Map<string, number[]>();
  for (const b of beers.values()) {
    beersByProducer.set(b.brewery_id, [...(beersByProducer.get(b.brewery_id) || []), b]);
    const code = gtin(b.upc);
    if (code) codes.set(code, [...(codes.get(code) || []), b.id]);
  }
  const peersByProducer = new Map<string, Row[]>();
  const peersByName = new Map<string, Row[]>();
  for (const c of candidates.values()) {
    if (!text(c.name)) continue;
    const p = normalizeBreweryName(String(c.brewery_name || ''));
    const n = normalizeBeerName(c.name);
    peersByProducer.set(p, [...(peersByProducer.get(p) || []), c]);
    peersByName.set(n, [...(peersByName.get(n) || []), c]);
  }
  const pairIds = new Set<number>();
  for (const p of snapshot.pairs) {
    if (p.status === 'pending') { pairIds.add(p.candidate_id); pairIds.add(p.candidate_id_b); }
  }
  const decided = new Set(snapshot.decisions.map(d => d.candidate_id));
  const intents = new Set(snapshot.intents.map(d => d.candidate_id));
  const importedIds = new Set(snapshot.imported_candidates.map(d => d.id));
  const mappedSources = new Set<string>();
  for (const m of snapshot.identity_evidence?.source_mappings || []) {
    if (m.source && m.source_record_id) mappedSources.add(JSON.stringify([m.source, m.source_record_id]));
  }
  const mappingsComplete = snapshot.identity_evidence?.coverage?.source_mappings?.status === 'complete';
  const scope = new Set(snapshot.scope.batchIds);
  if (candidateIds && (!Array.isArray(candidateIds) || !candidateIds.length || candidateIds.length > limit ||
      !candidateIds.every(positive) || new Set(candidateIds).size !== candidateIds.length || afterId !== 0 ||
      candidateIds.some(id => !candidates.has(id) || !scope.has(candidates.get(id)?.batch_id)))) {
    throw new Error('Invalid explicit candidate IDs');
  }
  const wanted = candidateIds ? new Set(candidateIds) : null;
  const selected = [...candidates.values()].filter(c => scope.has(c.batch_id) && c.id > afterId && (!wanted || wanted.has(c.id)))
    .sort((a, b) => a.id - b.id).slice(0, limit);
  const records = selected.map(c => {
    const reasons: string[] = [];
    const claim = claims.get(c.id);
    if (c.review_status !== 'pending' || decided.has(c.id) || intents.has(c.id) ||
        c.matched_beer_id != null || c.duplicate_of_candidate_id != null || importedIds.has(c.id)) reasons.push('prior_review_or_match');
    if (pairIds.has(c.id)) reasons.push('unresolved_pair');
    if (!mappingsComplete) reasons.push('source_mapping_coverage_incomplete');
    if (mappedSources.has(JSON.stringify([c.source, c.source_record_id]))) reasons.push('source_already_mapped');
    if (!claim || !hash(c.payload_sha256) || claim.payload_sha256 !== c.payload_sha256) reasons.push('missing_or_stale_research');
    const p = claim && breweries.get(claim.producer_id);
    const producerKey = normalizeBreweryName(String(c.brewery_name || ''));
    const matches = byProducerName.get(producerKey) || [];
    if (!claim || !active(p) || matches.length !== 1 || matches[0]?.id !== claim.producer_id ||
        !validHost(claim.source_url, hosts.get(claim.producer_id) || [])) reasons.push('producer_or_source_unverified');
    if (!claim || !text(claim.name) || !text(c.name) ||
        normalizeBeerName(claim.name) !== normalizeBeerName(c.name)) reasons.push('name_unverified');
    const style = claim && styles.get(claim.style_id);
    if (!active(style) || !active(categories.get(style?.cat_id))) reasons.push('taxonomy_unresolved');
    if (!claim || (claim.abv !== null && (typeof claim.abv !== 'number' || !Number.isFinite(claim.abv) ||
        claim.abv < 0 || claim.abv > 100))) reasons.push('invalid_abv');
    const rivals = new Set<number>();
    const names = claim && p && text(claim.name) ? [claim.name, ...aliases.filter(a => a.producer_id === p.id &&
      [a.name, ...a.aliases].some(n => normalizeBeerName(n) === normalizeBeerName(claim.name)))
      .flatMap(a => [a.name, ...a.aliases])] : [];
    if (claim && text(claim.name) && p) {
      const code = gtin(c.barcode);
      for (const id of code ? codes.get(code) || [] : []) rivals.add(id);
      for (const b of beersByProducer.get(p.id) || []) {
        if (names.some(n => isPossibleBeerRival(n, b.name))) rivals.add(b.id);
      }
    }
    const peerIds = new Set<number>();
    if (claim && text(claim.name) && p) {
      const peers = [...(peersByProducer.get(producerKey) || []), ...(peersByName.get(normalizeBeerName(claim.name)) || [])];
      for (const other of peers) {
        if (other.id === c.id) continue;
        const sameProducer = normalizeBreweryName(String(other.brewery_name || '')) === producerKey;
        const sameName = normalizeBeerName(other.name) === normalizeBeerName(claim.name);
        if (sameProducer || (sameName && !other.brewery_name)) {
          if (names.some(n => isPossibleBeerRival(n, other.name))) peerIds.add(other.id);
        }
      }
    }
    if (rivals.size) reasons.push('possible_catalog_match');
    if (peerIds.size) reasons.push('possible_staged_match');
    return {
      candidate_id: c.id, payload_sha256: c.payload_sha256,
      lead: { name: c.name, brewery_name: c.brewery_name, style: c.style, source: c.source,
        source_record_id: c.source_record_id },
      outcome: reasons.length ? 'hold' : 'ready_for_batch_review',
      reasons: [...new Set(reasons)].sort(), catalog_rival_ids: [...rivals].sort((a, b) => a - b),
      staged_rival_ids: [...peerIds].sort((a, b) => a - b),
      proposal: reasons.length || !claim || !p || !style ? null : {
        name: claim.name, brewery_id: p.id, style_id: style.id, category_id: style.cat_id,
        abv: claim.abv, source_url: claim.source_url, artwork: 'none',
      },
    };
  });
  const content = { version: 'catalog-batch-plan/1', snapshot_sha256: sha256,
    policy_sha256: sha256Hex(canonicalStringify(policy)), research_sha256: sha256Hex(canonicalStringify(research)),
    scope: { batchIds: [...scope].sort((a, b) => a - b), limit, after_id: afterId,
      candidate_ids: candidateIds ? [...candidateIds].sort((a, b) => a - b) : null,
      next_after_id: selected.length ? selected[selected.length - 1].id : null, global_staging_complete: false },
    counts: { reviewed: records.length, ready: records.filter(r => r.outcome === 'ready_for_batch_review').length,
      held: records.filter(r => r.outcome === 'hold').length }, records };
  return { ...content, sha256: sha256Hex(canonicalStringify(content)) };
}
