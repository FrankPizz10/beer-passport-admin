import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { conflict, invalidParameter, sendError, serviceUnavailable } from '../errors';
import { parseIdParam } from '../pagination';
import { canonicalStringify, payloadSha256, sha256Hex } from '../discoveryManifestCore';
import { normalizeBeerName, normalizeBreweryName } from '../discoveryMatchCore';
import { isPossibleBeerRival } from '../catalogBatchRivals';
import { parseReviewIntent } from '../discoveryReviewIntent';

const MAX_PREPARE = 100;
const positive = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const hash = (n: unknown): n is string => typeof n === 'string' && /^[a-f0-9]{64}$/.test(n);
const allowedUsers = (value: string | undefined) => new Set(
  (value || '').split(',').map(v => v.trim()).filter(v => /^[1-9][0-9]*$/.test(v)).map(Number),
);

export function validateBatchPlan(input: any, batchId: number) {
  if (!input || typeof input !== 'object' || input.version !== 'catalog-batch-plan/1' || !hash(input.sha256)) {
    throw invalidParameter('A catalog batch plan is required.');
  }
  const { sha256, ...content } = input;
  if (sha256Hex(canonicalStringify(content)) !== sha256 || !hash(input.snapshot_sha256) ||
      !hash(input.policy_sha256) || !hash(input.research_sha256) ||
      !Array.isArray(input.scope?.batchIds) || input.scope.batchIds.length !== 1 ||
      input.scope.batchIds[0] !== batchId || !Array.isArray(input.records) ||
      input.records.length < 1 || input.records.length > MAX_PREPARE) {
    throw invalidParameter('Invalid plan digest, scope or size. Prepare at most 100 records from one batch.');
  }
  const ids = new Set<number>();
  const ready = [];
  for (const r of input.records) {
    if (!r || !positive(r.candidate_id) || ids.has(r.candidate_id) || !hash(r.payload_sha256) ||
        !Array.isArray(r.reasons) || !Array.isArray(r.catalog_rival_ids) || !Array.isArray(r.staged_rival_ids)) {
      throw invalidParameter('Invalid or duplicate plan record.');
    }
    ids.add(r.candidate_id);
    if (r.outcome === 'hold') continue;
    if (r.outcome !== 'ready_for_batch_review' || r.reasons.length || r.catalog_rival_ids.length ||
        r.staged_rival_ids.length || !r.proposal || !positive(r.proposal.brewery_id) ||
        !positive(r.proposal.style_id) || !positive(r.proposal.category_id) || r.proposal.artwork !== 'none' ||
        typeof r.proposal.name !== 'string' || !r.proposal.name.trim() || r.proposal.name.length > 600 ||
        !(r.proposal.abv === null || typeof r.proposal.abv === 'number' && Number.isFinite(r.proposal.abv) &&
          r.proposal.abv >= 0 && r.proposal.abv <= 100)) throw invalidParameter('Invalid ready record.');
    try {
      const url = new URL(r.proposal.source_url);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error();
    } catch { throw invalidParameter('Invalid evidence URL.'); }
    ready.push(r);
  }
  if (!ready.length) throw invalidParameter('Plan has no ready records.');
  return { sha256, ready };
}

// Existing Admin authentication applies. An additional explicit allowlist is
// required for this bulk write path. The owner still approves the manifest.
export const createCatalogBatchPreparationRouter = (read: any, write: any) => {
  const router = Router();
  router.post('/discovery/batches/:id/prepare-catalog', async (req: Request, res: Response) => {
    try {
      if (!write) throw serviceUnavailable('Discovery writes are not configured.');
      const actor = res.locals.user?.id;
      const uid = res.locals.firebaseUid;
      if (!positive(actor) || typeof uid !== 'string' ||
          !allowedUsers(process.env.CATALOG_BATCH_PREPARER_USER_IDS).has(actor)) {
        res.status(403).json({ error: { code: 'forbidden', message: 'Bulk preparation is not enabled for this user.' } });
        return;
      }
      const batchId = parseIdParam(req.params.id);
      const { sha256, ready } = validateBatchPlan(req.body?.plan, batchId);
      const ids = ready.map((r: any) => r.candidate_id).sort((a: number, b: number) => a - b);
      const [breweries, styles, categories, beers] = await Promise.all([
        read.breweries.findMany({ select: { id: true, name: true, archived_at: true } }),
        read.styles.findMany({ select: { id: true, style_name: true, cat_id: true, archived_at: true } }),
        read.categories.findMany({ select: { id: true, archived_at: true } }),
        read.beers.findMany({ select: { id: true, name: true, brewery_id: true, upc: true } }),
      ]);
      const results = await write.$transaction(async (tx: any) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM discovery_candidates
          WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
        const [candidates, pairs, decisions, intents, staged, imported] = await Promise.all([
          tx.discovery_candidates.findMany({ where: { id: { in: ids }, batch_id: batchId } }),
          tx.discovery_candidate_pairs.findMany({ where: { status: 'pending',
            OR: [{ candidate_id: { in: ids } }, { candidate_id_b: { in: ids } }] } }),
          tx.discovery_decisions.findMany({ where: { candidate_id: { in: ids } }, select: { candidate_id: true } }),
          tx.discovery_review_intents.findMany({ where: { candidate_id: { in: ids } }, select: { candidate_id: true } }),
          tx.discovery_candidates.findMany({ where: { batch_id: batchId }, select: {
            id: true, name: true, brewery_name: true,
          } }),
          tx.discovery_candidates.findMany({ where: { review_status: 'imported' }, select: {
            source: true, source_record_id: true,
          } }),
        ]);
        if (candidates.length !== ids.length || pairs.length || decisions.length || intents.length) {
          throw conflict('Plan candidates changed or have prior review. Regenerate the plan.');
        }
        const byId = new Map<number, any>(candidates.map((c: any) => [c.id, c]));
        const prepared: Array<{ candidate: any; intent: ReturnType<typeof parseReviewIntent> }> = [];
        const proposalNames = new Set<string>();
        for (const r of ready) {
          const c: any = byId.get(r.candidate_id);
          const p = r.proposal;
          const brewery: any = breweries.find((b: any) => b.id === p.brewery_id);
          const style: any = styles.find((s: any) => s.id === p.style_id);
          const category: any = categories.find((s: any) => s.id === p.category_id);
          const producerKey = normalizeBreweryName(String(c?.brewery_name || ''));
          const producerMatches = breweries.filter((b: any) => normalizeBreweryName(b.name) === producerKey);
          if (!c || c.review_status !== 'pending' || c.matched_beer_id != null || c.duplicate_of_candidate_id != null ||
              payloadSha256(c.payload) !== r.payload_sha256 || !brewery || brewery.archived_at || !style ||
              style.archived_at || !category || category.archived_at || style.cat_id !== category.id ||
              producerMatches.length !== 1 || producerMatches[0].id !== brewery.id ||
              normalizeBeerName(c.name) !== normalizeBeerName(p.name) ||
              imported.some((x: any) => x.source === c.source && x.source_record_id === c.source_record_id)) {
            throw conflict(`Candidate ${r.candidate_id} changed or no longer resolves uniquely.`);
          }
          const nameKey = normalizeBeerName(p.name);
          const key = JSON.stringify([brewery.id, nameKey]);
          const catalogRival = beers.some((b: any) =>
            (b.brewery_id === brewery.id && isPossibleBeerRival(p.name, b.name)) ||
            (typeof c.barcode === 'string' && c.barcode.trim().length > 0 && c.barcode === b.upc));
          const stagedRival = staged.some((other: any) => other.id !== c.id &&
            normalizeBreweryName(String(other.brewery_name || '')) === producerKey &&
            isPossibleBeerRival(p.name, other.name));
          if (catalogRival || stagedRival || proposalNames.has(key)) throw conflict(`Candidate ${c.id} has a possible rival.`);
          proposalNames.add(key);
          prepared.push({ candidate: c, intent: parseReviewIntent({ mode: 'new_beer', beer: {
            name: p.name, brewery_name: brewery.name, style: style.style_name, abv: p.abv,
            ibu: null, barcode: null, description: null,
          } }) });
        }
        for (const { candidate: c, intent } of prepared) {
          await tx.discovery_review_intents.create({ data: { candidate_id: c.id, intent,
            previous_intent: { mode: 'staged_source', beer: { name: c.name, brewery_name: c.brewery_name,
              style: c.style, abv: c.abv, ibu: c.ibu, barcode: c.barcode, description: c.description } },
            decided_by: actor, decided_by_uid: uid } });
          const updated = await tx.discovery_candidates.updateMany({ where: { id: c.id, review_status: 'pending' },
            data: { review_status: 'selected', hold_reason: null, updated_at: new Date() } });
          if (updated.count !== 1) throw conflict('Concurrent candidate decision.');
          await tx.discovery_decisions.create({ data: { candidate_id: c.id, pair_id: null, decision: 'select',
            from_status: 'pending', to_status: 'selected', reason: null, note: `catalog-batch-plan:${sha256}`,
            decided_by: actor, decided_by_uid: uid } });
        }
        return prepared.map(x => x.candidate.id);
      }, { timeout: 120000, maxWait: 10000 });
      res.status(201).json({ batch_id: batchId, plan_sha256: sha256, selected_ids: results,
        held_ids: req.body.plan.records.filter((r: any) => r.outcome === 'hold').map((r: any) => r.candidate_id) });
    } catch (e) { sendError(res, e); }
  });
  return router;
};
