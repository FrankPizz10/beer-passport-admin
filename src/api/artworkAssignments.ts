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
export interface Placement {
  focal_point?: { x: number; y: number };
  foreground_anchor?: "bottom_left" | "bottom_center" | "center";
  foreground_scale?: number;
  scrim?: "none" | "surface";
  matte?: "none" | "day_card" | "night_card";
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
