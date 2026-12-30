import { ArtworkAssignment } from "./artwork";
import { apiGet } from "./client";
import { ListResponse } from "./types";

export type TargetType =
  "beer" | "style" | "category" | "brewery" | "collection" | "avatar" | "global";
export type ArtworkTarget =
  | { type: "beer" | "style" | "category" | "brewery" | "collection"; id: number }
  | { type: "avatar" | "global"; id: string };

export interface AssignmentEvent {
  id: number;
  event: string;
  actor_uid: string | null;
  previous_version_id: number | null;
  new_version_id: number | null;
  note: string | null;
  created_at: string;
}
export interface AssignmentDetail extends ArtworkAssignment {
  events: AssignmentEvent[];
}
export interface PublishedAssignment {
  id: number;
  assetId: number;
  versionId: number;
  versionNumber: number;
  role: string;
  placement: unknown;
  assetTitle: string;
}
export interface Placement {
  focal_point?: { x: number; y: number };
  foreground_anchor?: "bottom_left" | "bottom_center" | "center";
  foreground_scale?: number;
  scrim?: "none" | "surface";
  matte?: "none" | "day_card" | "night_card";
}

// Empty strings represent the slot default in the editor.
export interface PlacementFields {
  focalX: string;
  focalY: string;
  anchor: string;
  scale: string;
  scrim: string;
  matte: string;
}

export function emptyPlacementFields(): PlacementFields {
  return { focalX: "", focalY: "", anchor: "", scale: "", scrim: "", matte: "" };
}

// The server accepts only matte for every role, scene crop/scrim for scenes,
// and foreground positioning for glassware. Ignore stale fields from other roles.
export function placementForRole(role: string, fields: PlacementFields): Placement {
  const placement: Placement = {};
  const { focalX, focalY, anchor, scale, scrim, matte } = fields;
  if (role === "scene") {
    if (focalX || focalY) {
      const x = Number(focalX);
      const y = Number(focalY);
      if (
        !focalX ||
        !focalY ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        x < 0 ||
        x > 1 ||
        y < 0 ||
        y > 1
      ) {
        throw new Error("Enter both focal coordinates between 0 and 1.");
      }
      placement.focal_point = { x, y };
    }
    if (scrim) {
      if (scrim !== "none" && scrim !== "surface") throw new Error("Invalid scrim.");
      placement.scrim = scrim;
    }
  }
  if (role === "glassware") {
    if (anchor) {
      if (anchor !== "bottom_left" && anchor !== "bottom_center" && anchor !== "center")
        throw new Error("Invalid foreground anchor.");
      placement.foreground_anchor = anchor;
    }
    if (scale) {
      const value = Number(scale);
      if (!Number.isFinite(value) || value < 0.7 || value > 1.3)
        throw new Error("Foreground scale must be between 0.7 and 1.3.");
      placement.foreground_scale = value;
    }
  }
  if (matte) {
    if (matte !== "none" && matte !== "day_card" && matte !== "night_card")
      throw new Error("Invalid matte.");
    placement.matte = matte;
  }
  return placement;
}

// Mirrors the server's typed target constraints. The role comes from the asset.
export const targetRoles: Record<Exclude<TargetType, "global">, readonly string[]> = {
  beer: ["scene", "glassware"],
  style: ["scene", "glassware"],
  category: ["scene", "glassware"],
  brewery: ["scene"],
  collection: ["scene", "collection_stamp"],
  avatar: ["avatar"],
};
export const globalRoles: Record<string, string> = {
  "global.stamp.generic": "collection_stamp",
  "global.scene.default": "scene",
  "global.glassware.default": "glassware",
  "home.hero": "scene",
  "passport.cover": "passport",
  "app.icon": "icon",
  "app.splash": "screen_art",
  "screen.empty_state": "screen_art",
  "screen.recovery": "screen_art",
};
export const avatarIds = Array.from(
  { length: 13 },
  (_, index) => `AV-${String(index + 1).padStart(2, "0")}`,
);
export const targetTypes: TargetType[] = [
  "beer",
  "style",
  "category",
  "brewery",
  "collection",
  "avatar",
  "global",
];

export function supportsTarget(role: string, type: TargetType): boolean {
  return type === "global"
    ? Object.values(globalRoles).includes(role)
    : targetRoles[type].includes(role);
}

export function validTarget(role: string, target: ArtworkTarget): boolean {
  if (!supportsTarget(role, target.type)) return false;
  if (target.type === "global") return globalRoles[target.id] === role;
  if (target.type === "avatar") return avatarIds.includes(target.id);
  return (
    typeof target.id === "number" &&
    Number.isInteger(target.id) &&
    target.id > 0 &&
    target.id <= 2147483647
  );
}

export interface CatalogTarget {
  id: number;
  name: string;
}

// Reuse the existing bounded catalog lists and their q filters.
export async function searchArtworkTargets(
  type: Exclude<TargetType, "avatar" | "global">,
  query: string,
): Promise<CatalogTarget[]> {
  const paths = {
    beer: "beers",
    style: "styles",
    category: "categories",
    brewery: "breweries",
    collection: "collections",
  };
  const result = await apiGet<
    ListResponse<{ id: number; name?: string; style_name?: string; cat_name?: string }>
  >(`/catalog/${paths[type]}`, { q: query.trim(), page_size: 20 });
  return result.results.map((row) => ({
    id: row.id,
    name: row.name || row.style_name || row.cat_name || `#${row.id}`,
  }));
}

export function assignmentTarget(a: ArtworkAssignment): string {
  const targets = [
    ["Beer", a.beer_id],
    ["Style", a.style_id],
    ["Category", a.category_id],
    ["Brewery", a.brewery_id],
    ["Collection", a.collection_id],
    ["Avatar", a.avatar_id],
    ["Global", a.global_slot],
  ];
  const target = targets.find(([, id]) => id !== null && id !== undefined);
  return target ? `${target[0]} ${target[1]}` : "Not recorded";
}

// A stored assignment must identify exactly one target before it can be reviewed.
export function assignmentLookupTarget(a: ArtworkAssignment): ArtworkTarget {
  const candidates = [
    { type: "beer", id: a.beer_id },
    { type: "style", id: a.style_id },
    { type: "category", id: a.category_id },
    { type: "brewery", id: a.brewery_id },
    { type: "collection", id: a.collection_id },
    { type: "avatar", id: a.avatar_id },
    { type: "global", id: a.global_slot },
  ].filter((target) => target.id !== null && target.id !== undefined);
  const target = candidates[0] as ArtworkTarget | undefined;
  if (candidates.length !== 1 || !target || !validTarget(a.role, target)) {
    throw new Error("Assignment target or role is invalid.");
  }
  return target;
}

// Historical placement is applied field by field, as in D6B. Invalid or
// inapplicable values never affect the preview.
export function readDraftPlacement(value: unknown, role: string): Placement {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const p = value as Record<string, unknown>;
  const result: Placement = {};
  const f = p.focal_point as Record<string, unknown> | null;
  const coordinate = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;
  if (
    role === "scene" &&
    f &&
    typeof f === "object" &&
    !Array.isArray(f) &&
    Object.keys(f).every((k) => k === "x" || k === "y") &&
    coordinate(f.x) &&
    coordinate(f.y)
  )
    result.focal_point = { x: f.x, y: f.y };
  if (role === "scene" && (p.scrim === "none" || p.scrim === "surface")) result.scrim = p.scrim;
  if (role === "glassware") {
    if (
      p.foreground_anchor === "bottom_left" ||
      p.foreground_anchor === "bottom_center" ||
      p.foreground_anchor === "center"
    )
      result.foreground_anchor = p.foreground_anchor;
    if (
      typeof p.foreground_scale === "number" &&
      Number.isFinite(p.foreground_scale) &&
      p.foreground_scale >= 0.7 &&
      p.foreground_scale <= 1.3
    )
      result.foreground_scale = p.foreground_scale;
  }
  if (p.matte === "none" || p.matte === "day_card" || p.matte === "night_card")
    result.matte = p.matte;
  return result;
}
