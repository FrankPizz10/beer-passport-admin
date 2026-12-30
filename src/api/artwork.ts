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
async function getArtwork<T>(path: string): Promise<T> {
  const origin = serverOrigin();
  const user = auth.currentUser;
  if (!user) throw new ApiError(401, "Sign in to view artwork.");
  const token = await user.getIdToken();
  if (!token || auth.currentUser !== user) throw new ApiError(401, "Sign in to view artwork.");
  const response = await fetch(`${origin}/admin/artwork${path}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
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
  return getArtwork<ArtworkPage>(`/assets?${params}`);
}

export function getArtworkAsset(id: number): Promise<ArtworkAssetDetail> {
  return getArtwork<ArtworkAssetDetail>(`/assets/${validId(id)}`);
}

export function getArtworkVersion(id: number): Promise<ArtworkVersionDetail> {
  return getArtwork<ArtworkVersionDetail>(`/versions/${validId(id)}`);
}
