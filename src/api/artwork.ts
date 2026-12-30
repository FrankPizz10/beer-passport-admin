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
    ...(method === "POST" ? { body: "{}" } : {}),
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
            : "Artwork service is unavailable. Try again later.";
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
  const slot = d.slot_class.replace(".", "_");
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
