import { auth } from "../Firebase/firebase";
import { ApiError } from "./client";

export interface ArtworkAsset {
  id: number;
  title: string;
  role: string;
  status: string;
  provenance_source_kind: string;
  provenance_source_ref: string;
  rights_status: string;
  created_at: string;
  updated_at: string;
}

export interface ArtworkVersionSummary {
  id: number;
  version_number: number;
  status: string;
  policy_id: number | null;
}

export interface ArtworkAssignment {
  id: number;
  role: string;
  asset_id: number;
  version_id: number;
  status: string;
  beer_id: number | null;
  style_id: number | null;
  category_id: number | null;
  brewery_id: number | null;
  collection_id: number | null;
  avatar_id: string | null;
  global_slot: string | null;
  placement: unknown;
  exception_reason: string | null;
}

export interface ArtworkLifecycleEvent {
  id: number;
  action: string;
  from_status: string | null;
  to_status: string | null;
  actor_uid: string;
  created_at: string;
}

export interface ArtworkAssetDetail extends ArtworkAsset {
  versions: ArtworkVersionSummary[];
  assignments: ArtworkAssignment[];
  lifecycleEvents: ArtworkLifecycleEvent[];
}

export interface ArtworkDerivative {
  id: number;
  slot_class: string;
  width: number;
  height: number;
  format: string;
  byte_size: number;
  sha256: string;
}

export interface ArtworkVariant {
  id: number;
  variant: string;
  width: number;
  height: number;
  alpha_channel: boolean;
  master_sha256: string;
  derivatives: ArtworkDerivative[];
}

export interface ArtworkVersionDetail extends ArtworkVersionSummary {
  asset_id: number;
  asset: ArtworkAsset;
  policy: { id: number; sha256: string } | null;
  master_sha256: string;
  width: number;
  height: number;
  alpha_channel: boolean;
  variants: ArtworkVariant[];
  assignments: ArtworkAssignment[];
  lifecycleEvents: ArtworkLifecycleEvent[];
}

export interface ArtworkPage {
  results: ArtworkAsset[];
  next: number | null;
}

function serverOrigin(): string {
  const configured =
    process.env.REACT_APP_SERVER_URL ||
    (process.env.NODE_ENV === "development" ? "http://localhost:3000" : "");
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error("Artwork server URL is not configured.");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && local)) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("Artwork server URL must be a secure origin or a local HTTP origin.");
  }
  return url.origin;
}

function validId(id: number): number {
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    throw new Error("Invalid artwork ID.");
  }
  return id;
}

// Paths are constructed here so callers cannot send an ID token to another origin.
async function requestArtwork<T>(
  path: string,
  method: "GET" | "POST" = "GET",
  signal?: AbortSignal,
  body: unknown = {},
): Promise<T> {
  const origin = serverOrigin();
  const user = auth.currentUser;
  if (!user) throw new ApiError(401, "Sign in to view artwork.");
  const token = await user.getIdToken();
  if (!token || auth.currentUser !== user) throw new ApiError(401, "Sign in to view artwork.");
  const response = await fetch(`${origin}/admin/artwork${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    signal,
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
  });
  if (!response.ok) {
    const message =
      response.status === 401
        ? "Your session is no longer valid. Sign in again."
        : response.status === 403
          ? "You do not have access to artwork."
          : response.status === 404
            ? "Artwork not found."
            : response.status === 422
              ? "Artwork state or integrity verification failed."
              : [400, 413].includes(response.status)
                ? "Artwork request was rejected."
                : response.status === 409
                  ? "Artwork state conflicts with the request."
                  : response.status === 429
                    ? "Artwork service is busy."
                    : "Artwork service or storage is unavailable.";
    if (method === "POST" && (path === "/policies" || path === "/ingest")) {
      let detail = "";
      try {
        const data = await response.json();
        if (typeof data?.error?.message === "string") detail = data.error.message.slice(0, 300);
      } catch {
        // Authentication middleware may return a different response shape.
      }
      throw new ApiError(response.status, detail ? `${message} ${detail}` : message);
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T;
}

export function getArtworkAssets(after?: number): Promise<ArtworkPage> {
  const params = new URLSearchParams({ limit: "50" });
  if (after !== undefined) params.set("after", String(validId(after)));
  return requestArtwork<ArtworkPage>(`/assets?${params}`);
}

export function getArtworkAsset(id: number): Promise<ArtworkAssetDetail> {
  return requestArtwork<ArtworkAssetDetail>(`/assets/${validId(id)}`);
}

export function getArtworkVersion(id: number): Promise<ArtworkVersionDetail> {
  return requestArtwork<ArtworkVersionDetail>(`/versions/${validId(id)}`);
}

export type VersionLifecycleAction = "approve" | "retire" | "restore";
export type AssetLifecycleAction = "retire" | "restore";

async function lifecycleRequest(
  path: string,
  body: Record<string, number> = {},
): Promise<{ revision: string }> {
  const result = await requestArtwork<{ revision: string }>(path, "POST", undefined, body);
  if (!result || typeof result.revision !== "string" || !/^\d+$/.test(result.revision)) {
    throw new Error("Invalid artwork lifecycle response.");
  }
  return result;
}

export function changeArtworkVersion(
  id: number,
  action: VersionLifecycleAction,
): Promise<{ revision: string }> {
  if (!["approve", "retire", "restore"].includes(action)) throw new Error("Invalid action.");
  return lifecycleRequest(`/versions/${validId(id)}/${action}`);
}

export function changeArtworkAsset(
  id: number,
  action: AssetLifecycleAction,
  versionId?: number,
): Promise<{ revision: string }> {
  if (action === "restore") {
    return lifecycleRequest(`/assets/${validId(id)}/restore`, { versionId: validId(versionId!) });
  }
  if (action !== "retire" || versionId !== undefined) throw new Error("Invalid action.");
  return lifecycleRequest(`/assets/${validId(id)}/retire`);
}

export interface PreviewContext {
  assetId: number;
  versionId: number;
  variant: string;
  derivative: ArtworkDerivative;
}

function storageOrigins(): Set<string> {
  const configured = process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS || "";
  const origins = new Set<string>();
  for (const entry of configured.split(",").map((value) => value.trim())) {
    let url: URL;
    try {
      url = new URL(entry);
    } catch {
      throw new Error("Artwork preview storage is not configured.");
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol !== "https:" &&
        !(process.env.NODE_ENV !== "production" && local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      throw new Error("Artwork preview storage is not configured.");
    }
    origins.add(url.origin);
  }
  return origins;
}

// Match the server's derivative key structure, including the specific version and hash.
// A path-style S3 URL may also contain one bucket segment before the key.
function derivativePath(context: PreviewContext): string {
  const { assetId, versionId, variant, derivative: d } = context;
  // Server storage keys replace every dot in the managed slot class.
  const slot = d.slot_class.split(".").join("_");
  const segment = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  if (!segment.test(variant) || !segment.test(slot) || !/^[a-f0-9]{64}$/.test(d.sha256)) {
    throw new Error("Invalid artwork derivative.");
  }
  return `/artwork/assets/${validId(assetId)}/versions/${validId(versionId)}/derivatives/${variant}/${slot}/${validId(d.width)}/${d.sha256}`;
}

export async function getArtworkPreview(
  context: PreviewContext,
  signal?: AbortSignal,
): Promise<{ blob: Blob; expiresAt: number }> {
  const origins = storageOrigins();
  const path = derivativePath(context);
  const user = auth.currentUser;
  const started = Date.now();
  const result = await requestArtwork<{ url: string; expiresIn: number }>(
    `/derivatives/${validId(context.derivative.id)}/preview`,
    "POST",
    signal,
  );
  if (!user || auth.currentUser !== user) throw new ApiError(401, "Sign in to view artwork.");
  let url: URL;
  try {
    url = new URL(result.url);
  } catch {
    throw new Error("Invalid artwork preview response.");
  }
  const prefix = url.pathname.endsWith(path) ? url.pathname.slice(0, -path.length) : null;
  if (
    !origins.has(url.origin) ||
    url.username ||
    url.password ||
    url.hash ||
    (prefix !== "" && (prefix === null || !/^\/[a-z0-9][a-z0-9.-]*$/.test(prefix))) ||
    !Number.isInteger(result.expiresIn) ||
    result.expiresIn < 1 ||
    result.expiresIn > 120
  ) {
    throw new Error("Invalid artwork preview response.");
  }
  const expiresAt = started + result.expiresIn * 1000;
  if (Date.now() >= expiresAt) throw new Error("Preview expired. Refresh to try again.");
  let blob: Blob;
  try {
    const response = await fetch(url.href, {
      signal,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "image/png"
    ) {
      throw new Error();
    }
    blob = await response.blob();
  } catch {
    // Fetch errors can contain the signed URL. Never propagate them to the UI.
    throw new Error("Preview storage is unavailable or the link expired. Refresh to try again.");
  }
  if (auth.currentUser !== user) throw new ApiError(401, "Sign in to view artwork.");
  if (Date.now() >= expiresAt) throw new Error("Preview expired. Refresh to try again.");
  return { blob, expiresAt };
}

export type ArtworkTheme = "day" | "night" | "transparent" | "other";

export interface InventoryArtwork {
  asset_id: string;
  relative_path: string;
  file_name: string;
  byte_size: number;
  format: string;
  width: number;
  height: number;
  alpha_channel: boolean;
  transparent_pixels: boolean | null;
  sha256: string;
  candidate_role: string | null;
  variant_theme: string | null;
  kind: string;
  proposed_slot: string | null;
  group_id: string | null;
  provenance: { source_id: string | null; source_url: string | null };
  rights_status: string;
  status: string;
  notes: string | null;
}

export interface ReviewedPolicy {
  id: number;
  sha256: string;
  registered_by: string;
  document: {
    artwork: {
      identity: string;
      title: string;
      role: string;
      provenance: {
        kind: "owner_confirmed" | "licensed";
        sourceId: string;
        sourceUrl: string | null;
      };
      variants: Partial<Record<ArtworkTheme, { sha256: string; sourceId: string; slot: string }>>;
    };
    slots: Record<string, { role: string; width: number; height: number; fit: string }>;
  };
}

export interface ArtworkIngestResult {
  assetId: number;
  versionId: number;
  reused: boolean;
}

export function getArtworkPolicy(id: number): Promise<ReviewedPolicy> {
  return requestArtwork<ReviewedPolicy>(`/policies/${validId(id)}`);
}

export function registerArtworkPolicy(sha256: string): Promise<{ id: number; sha256: string }> {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Enter a lowercase SHA-256 digest.");
  return requestArtwork("/policies", "POST", undefined, { sha256 });
}

export function ingestArtwork(
  policyId: number,
  submissions: Partial<Record<ArtworkTheme, { entry: InventoryArtwork; base64: string }>>,
): Promise<ArtworkIngestResult> {
  const id = validId(policyId);
  const controller = new AbortController();
  // A client timeout leaves the outcome uncertain. Never retry automatically.
  const timeout = window.setTimeout(() => controller.abort(), 135000);
  return requestArtwork<ArtworkIngestResult>("/ingest", "POST", controller.signal, {
    policyId: id,
    submissions,
  }).finally(() => window.clearTimeout(timeout));
}

export function createArtworkAssignment(input: {
  assetId: number;
  versionId: number;
  target: import("./artworkAssignments").ArtworkTarget;
  placement?: import("./artworkAssignments").Placement;
  exceptionReason?: string;
}): Promise<ArtworkAssignment> {
  // Keep the server as the authority for role compatibility and eligibility.
  validId(input.assetId);
  validId(input.versionId);
  const { target, placement, exceptionReason } = input;
  if (JSON.stringify(placement ?? {}).length > 8192 || (exceptionReason?.length ?? 0) > 1024) {
    throw new Error("Assignment metadata exceeds the allowed size.");
  }
  return requestArtwork("/assignments", "POST", undefined, {
    assetId: input.assetId,
    versionId: input.versionId,
    target,
    ...(placement ? { placement } : {}),
    ...(exceptionReason ? { exceptionReason } : {}),
  });
}

export function getArtworkAssignment(
  id: number,
): Promise<import("./artworkAssignments").AssignmentDetail> {
  return requestArtwork(`/assignments/${validId(id)}`);
}

export async function getCurrentArtworkAssignment(
  target: import("./artworkAssignments").ArtworkTarget,
  role: string,
): Promise<import("./artworkAssignments").PublishedAssignment | null> {
  const query = new URLSearchParams({
    targetType: target.type,
    targetId: String(target.id),
    role,
  });
  const result = await requestArtwork<{
    current: import("./artworkAssignments").PublishedAssignment | null;
  }>(`/assignments/current?${query}`);
  if (result?.current === null) return null;
  const pin = result?.current;
  if (
    !pin ||
    !Number.isInteger(pin.id) ||
    pin.id < 1 ||
    !Number.isInteger(pin.assetId) ||
    pin.assetId < 1 ||
    !Number.isInteger(pin.versionId) ||
    pin.versionId < 1 ||
    !Number.isInteger(pin.versionNumber) ||
    pin.versionNumber < 1 ||
    typeof pin.assetTitle !== "string" ||
    !pin.assetTitle ||
    pin.role !== role ||
    !("placement" in pin)
  )
    throw new Error("Invalid current assignment response.");
  return pin;
}

export async function publishArtworkAssignment(
  id: number,
  expectedCurrentId: number | null,
): Promise<{ assignmentId: number; revision: string }> {
  const assignmentId = validId(id);
  if (expectedCurrentId !== null) validId(expectedCurrentId);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 135000);
  try {
    const result = await requestArtwork<{ assignmentId: number; revision: string }>(
      `/assignments/${assignmentId}/publish`,
      "POST",
      controller.signal,
      { expectedCurrentId },
    );
    if (
      !result ||
      result.assignmentId !== assignmentId ||
      !/^\d+$/.test(result.revision) ||
      typeof result.revision !== "string"
    )
      throw new Error("Invalid publication response.");
    return result;
  } finally {
    window.clearTimeout(timeout);
  }
}

// Mutations are sent once. An aborted request may still complete on the server.
export async function changeArtworkAssignment(
  id: number,
  action: "withdraw" | "rollback",
  expectedCurrentId?: number | null,
): Promise<{ assignmentId: number; revision: string }> {
  const assignmentId = validId(id);
  if (action === "rollback" && expectedCurrentId === undefined)
    throw new Error("A verified current assignment is required.");
  if (expectedCurrentId != null) validId(expectedCurrentId);
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 135000);
  try {
    const result = await requestArtwork<{ assignmentId: number; revision: string }>(
      `/assignments/${assignmentId}/${action}`,
      "POST",
      controller.signal,
      action === "rollback" ? { expectedCurrentId } : {},
    );
    if (
      !result ||
      result.assignmentId !== assignmentId ||
      typeof result.revision !== "string" ||
      !/^\d+$/.test(result.revision)
    )
      throw new Error("Invalid assignment action response.");
    return result;
  } finally {
    window.clearTimeout(timeout);
  }
}

// This endpoint resolves published pins only. The role validates the target;
// the response includes all roles for that target.
export async function getArtworkResolution(
  target: import("./artworkAssignments").ArtworkTarget,
  role: string,
  theme: import("../artwork/composition").Theme,
  signal?: AbortSignal,
): Promise<import("../artwork/composition").Resolution> {
  const query = new URLSearchParams({
    targetType: target.type,
    targetId: String(target.id),
    role,
    theme,
  });
  const result = await requestArtwork<{ artwork: import("../artwork/composition").Resolution }>(
    `/resolution?${query}`,
    "GET",
    signal,
  );
  const art = result?.artwork;
  if (
    !art ||
    art.contract_version !== 1 ||
    art.theme !== theme ||
    art.composition?.version !== 1 ||
    !Array.isArray(art.composition.surfaces) ||
    !art.composition.surfaces.every((s) => typeof s.id === "string" && Array.isArray(s.layers))
  ) {
    throw new Error("Unsupported artwork composition response.");
  }
  return art;
}
