// The agent contract is deliberately independent of Admin response serializers.
// Every query uses an explicit projection and one database snapshot.
import { Prisma } from '@prisma/client';
import { canonicalStringify, payloadSha256, sha256Hex } from './discoveryManifestCore';
import { parseReviewIntent } from './discoveryReviewIntent';
import { projectIdentityEvidence, ReviewedAliasSection } from './agentIdentityEvidence';

export const AGENT_SNAPSHOT_VERSION = 'agent-catalog-snapshot/1';
export const ARTWORK_POLICY_VERSION = 'catalog-artwork-resolution/2';
const MAX_ROWS = 100000;

export type AgentSnapshotScope = { batchIds: number[]; artwork: boolean };

export class AgentSnapshotError extends Error {
  constructor(public code: 'reader_unavailable' | 'scope_too_large' | 'scope_not_found') {
    super(code);
  }
}

const bounded = async (model: any, select: object, where: object = {}) => {
  const rows = await model.findMany({ where, select, orderBy: { id: 'asc' }, take: MAX_ROWS + 1 });
  if (rows.length > MAX_ROWS) throw new AgentSnapshotError('scope_too_large');
  return rows;
};

const safeIntent = (value: unknown) => {
  try { return { valid: true, value: parseReviewIntent(value) }; }
  catch { return { valid: false, value: null }; }
};

// Import reports are stored in the append-only import event note. Never
// return the note itself or any unrecognized properties.
const importMappings = (note: unknown, manifest: any, candidateIds: Set<number>) => {
  if (typeof note !== 'string') return { valid: false, assignments: [] };
  try {
    const report = JSON.parse(note);
    if (!manifest || report.manifest_id !== manifest.id || report.sha256 !== manifest.sha256 ||
        report.dry_run !== false || !Array.isArray(report.id_assignments) ||
        report.id_assignments.length > MAX_ROWS) throw new Error();
    const assignments = report.id_assignments.map((a: any) => {
      if (!a || !Number.isSafeInteger(a.candidate_id) || a.candidate_id < 1 ||
          !candidateIds.has(a.candidate_id) || !Number.isSafeInteger(a.beer_id) || a.beer_id < 1 ||
          (a.brewery_id !== null && (!Number.isSafeInteger(a.brewery_id) || a.brewery_id < 1))) throw new Error();
      return { candidate_id: a.candidate_id, beer_id: a.beer_id, brewery_id: a.brewery_id };
    });
    return { valid: true, assignments };
  } catch { return { valid: false, assignments: [] }; }
};

export const readAgentSnapshot = async (client: any, scope: AgentSnapshotScope,
  reviewedAliasSource: ReviewedAliasSection | null = null) => {
  return client.$transaction(async (tx: any) => {
    // The dedicated login must be read-only at the PostgreSQL level. Never
    // fall back to the Admin viewer or any writer connection.
    const identity = await tx.$queryRaw`
      SELECT current_user AS name, current_setting('transaction_read_only') AS read_only,
        (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR
          EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)) AS elevated
      FROM pg_roles r WHERE r.rolname = current_user`;
    if (identity.length !== 1 || identity[0].name !== 'beerpassport_agent_reader' ||
        identity[0].read_only !== 'on' || identity[0].elevated) {
      throw new AgentSnapshotError('reader_unavailable');
    }

    const batchWhere = { batch_id: { in: scope.batchIds } };
    const batches = await bounded(tx.discovery_batches, {
      id: true, slug: true, source: true, bundle_sha256: true, candidates_sha256: true,
      record_count: true, status: true,
    }, { id: { in: scope.batchIds } });
    if (batches.length !== scope.batchIds.length) throw new AgentSnapshotError('scope_not_found');

    const beers = await bounded(tx.beers, {
      id: true, name: true, brewery_id: true, style_id: true, cat_id: true, abv: true,
      ibu: true, srm: true, upc: true, discontinued: true, archived_at: true,
    });
    const breweries = await bounded(tx.breweries, {
      id: true, name: true, city: true, state: true, country: true, archived_at: true,
    });
    const styles = await bounded(tx.styles, { id: true, style_name: true, cat_id: true, archived_at: true });
    const categories = await bounded(tx.categories, { id: true, cat_name: true, archived_at: true });
    const candidateRows = await bounded(tx.discovery_candidates, {
      id: true, batch_id: true, candidate_key: true, payload: true, name: true, brewery_name: true,
      style: true, abv: true, ibu: true, barcode: true, description: true, source: true,
      source_record_id: true, origin_bucket: true, origin_evidence: true, review_status: true, hold_reason: true,
      dedupe_outcome: true, matched_beer_id: true, duplicate_of_candidate_id: true,
    }, batchWhere);
    const candidates = candidateRows.map(({ payload, origin_evidence, ...row }: any) => ({
      ...row, payload_sha256: payloadSha256(payload),
    }));
    // Prior imports are global even when the review scope contains only one batch.
    const importedRows = await bounded(tx.discovery_candidates, {
      id: true, batch_id: true, candidate_key: true, source: true, source_record_id: true,
      payload: true, matched_beer_id: true,
    }, { review_status: 'imported' });
    const imported_candidates = importedRows.map(({ payload, ...row }: any) => ({
      ...row, payload_sha256: payloadSha256(payload),
    }));
    const decisions = await bounded(tx.discovery_decisions, {
      id: true, candidate_id: true, pair_id: true, decision: true, from_status: true,
      to_status: true, reason: true, created_at: true,
    }, { OR: [{ candidate: batchWhere }, { pair: { OR: [
      { batch: { id: { in: scope.batchIds } } }, { candidate: batchWhere }, { rival: batchWhere },
    ] } }] });
    const intents = (await bounded(tx.discovery_review_intents, {
      id: true, candidate_id: true, intent: true, created_at: true,
    }, { candidate: batchWhere })).map((r: any) => ({
      id: r.id, candidate_id: r.candidate_id, created_at: r.created_at, ...safeIntent(r.intent),
    }));
    const pairs = await bounded(tx.discovery_candidate_pairs, {
      id: true, batch_id: true, candidate_id: true, candidate_id_b: true, external_ref: true,
      comparison: true, method: true, score: true, status: true, decided_at: true,
    }, { OR: [{ batch: { id: { in: scope.batchIds } } }, { candidate: batchWhere }, { rival: batchWhere }] });
    const manifests = await bounded(tx.discovery_import_manifests, {
      id: true, batch_id: true, sha256: true, record_count: true, status: true,
      approved_sha256: true, imported_at: true,
    }, { OR: [batchWhere, { status: 'imported' }] });
    const events = await bounded(tx.discovery_manifest_events, {
      id: true, manifest_id: true, action: true, note: true,
    }, { action: 'import', manifest: { OR: [batchWhere, { status: 'imported' }] } });
    const manifestById = new Map(manifests.map((m: any) => [m.id, m]));
    const candidateIds = new Set<number>([...candidates, ...imported_candidates].map((c: any) => c.id));
    const mappings = events.map((e: any) => ({
      event_id: e.id, manifest_id: e.manifest_id, ...importMappings(e.note, manifestById.get(e.manifest_id), candidateIds),
    }));
    let identity_evidence: ReturnType<typeof projectIdentityEvidence>;
    try {
      identity_evidence = projectIdentityEvidence(
        candidateRows.map((c: any, i: number) => ({ ...c, payload_sha256: candidates[i].payload_sha256 })),
        imported_candidates, mappings, new Set(breweries.map((b: any) => b.id)), reviewedAliasSource,
      );
    } catch (e) {
      if (e instanceof Error && e.message === 'scope_too_large') throw new AgentSnapshotError('scope_too_large');
      throw e;
    }
    let artwork = null;
    if (scope.artwork) {
      // The database view checks canonical derivative keys without exposing
      // them to the reader. Include withdrawn pins so callers can explain skips.
      const rows: any[] = await tx.$queryRaw`
        SELECT id, role, beer_id, brewery_id, style_id, category_id, global_slot,
          asset_id, version_id, status, version_number, version_status, asset_status,
          variant_id, variant, alpha_channel, has_usable_derivative,
          foreground_preference, foreground_anchor, foreground_scale
        FROM public.agent_catalog_artwork ORDER BY id, variant_id LIMIT ${MAX_ROWS + 1}`;
      if (rows.length > MAX_ROWS) throw new AgentSnapshotError('scope_too_large');
      const pins = new Map<number, any>();
      for (const r of rows) {
        let pin = pins.get(r.id);
        if (!pin) {
          pin = {
            id: r.id, role: r.role, beer_id: r.beer_id, brewery_id: r.brewery_id,
            style_id: r.style_id, category_id: r.category_id, global_slot: r.global_slot,
            asset_id: r.asset_id, version_id: r.version_id, status: r.status,
            placement: {
              ...(r.foreground_preference != null ? { foreground_preference: r.foreground_preference } : {}),
              ...(r.foreground_anchor != null ? { foreground_anchor: r.foreground_anchor } : {}),
              ...(r.foreground_scale != null ? { foreground_scale: r.foreground_scale } : {}),
            },
            version: { number: r.version_number, status: r.version_status,
              asset_status: r.asset_status, variants: [] },
          };
          pins.set(r.id, pin);
        }
        if (r.variant_id !== null) pin.version.variants.push({
          id: r.variant_id, variant: r.variant, alpha_channel: r.alpha_channel,
          has_usable_derivative: r.has_usable_derivative,
        });
      }
      artwork = [...pins.values()];
    }
    const data = { version: AGENT_SNAPSHOT_VERSION, scope, beers, breweries, styles, categories,
      batches, candidates, imported_candidates, decisions, intents, pairs, manifests, mappings, identity_evidence,
      artwork, artwork_policy_version: scope.artwork ? ARTWORK_POLICY_VERSION : null };
    // Normalize Prisma Date values to the same ISO strings sent over HTTP.
    const wireData = JSON.parse(JSON.stringify(data));
    return { ...wireData, sha256: sha256Hex(canonicalStringify(wireData)) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 5000, timeout: 60000 });
};
