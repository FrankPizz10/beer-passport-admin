import {
  ArtworkTheme,
  InventoryArtwork,
  ReviewedPolicy,
  getArtworkAsset,
  getArtworkAssets,
} from "./artwork";

export const THEMES: ArtworkTheme[] = ["day", "night", "transparent", "other"];
export const MASTER_LIMIT = 16 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function policyThemes(policy: ReviewedPolicy): ArtworkTheme[] {
  const a = policy?.document?.artwork;
  if (!a || typeof a.identity !== "string" || !a.variants || !record(a.variants)) {
    throw new Error("Invalid registered policy.");
  }
  const keys = Object.keys(a.variants);
  const themes = THEMES.filter((theme) => keys.includes(theme));
  if (
    !themes.length ||
    themes.length !== keys.length ||
    themes.some((theme) => {
      const rule = a.variants[theme];
      return (
        !rule || !HASH.test(rule.sha256) || !rule.sourceId || !policy.document.slots?.[rule.slot]
      );
    })
  )
    throw new Error("Invalid registered policy variants.");
  return themes;
}

export function parseInventory(text: string): InventoryArtwork[] {
  const value: unknown = JSON.parse(text);
  if (!record(value) || value.schema_version !== 1 || !Array.isArray(value.assets)) {
    throw new Error("Choose an inventory v1 manifest.");
  }
  return value.assets as InventoryArtwork[];
}

function matchingEntry(
  policy: ReviewedPolicy,
  theme: ArtworkTheme,
  entries: InventoryArtwork[],
): InventoryArtwork {
  const a = policy.document.artwork;
  const rule = a.variants[theme]!;
  const matches = entries.filter((e) => e && e.sha256 === rule.sha256 && e.variant_theme === theme);
  if (matches.length !== 1) throw new Error(`${theme}: expected one matching inventory entry.`);
  const e = matches[0];
  const path = e.relative_path;
  const rights = a.provenance.kind === "owner_confirmed" ? "owned" : "licensed";
  const nullableText = (value: unknown) =>
    value === null || (typeof value === "string" && value.length <= 4096);
  if (
    e.asset_id !== `sha256:${rule.sha256}` ||
    e.status !== "approved" ||
    e.kind !== "individual" ||
    e.candidate_role !== a.role ||
    e.proposed_slot !== rule.slot ||
    e.rights_status !== rights ||
    e.provenance?.source_id !== rule.sourceId ||
    e.provenance?.source_url !== a.provenance.sourceUrl ||
    typeof path !== "string" ||
    path.length > 1024 ||
    path.includes("\\") ||
    path.includes(":") ||
    Array.from(path).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
    path.split("/").some((part) => !part || part === "." || part === "..") ||
    e.file_name !== path.split("/").pop() ||
    !nullableText(e.group_id) ||
    !nullableText(e.notes) ||
    !["png", "jpeg", "webp"].includes(e.format) ||
    !Number.isSafeInteger(e.byte_size) ||
    e.byte_size < 1 ||
    e.byte_size > MASTER_LIMIT ||
    !Number.isSafeInteger(e.width) ||
    !Number.isSafeInteger(e.height) ||
    e.width < 1 ||
    e.height < 1 ||
    e.width > 8192 ||
    e.height > 8192 ||
    e.width * e.height > 16777216 ||
    typeof e.alpha_channel !== "boolean" ||
    (e.transparent_pixels !== null && typeof e.transparent_pixels !== "boolean")
  )
    throw new Error(`${theme}: inventory entry does not match the reviewed policy or limits.`);
  // Send only inventory v1 fields, including the original review assertions.
  return {
    asset_id: e.asset_id,
    relative_path: e.relative_path,
    file_name: e.file_name,
    byte_size: e.byte_size,
    format: e.format,
    width: e.width,
    height: e.height,
    alpha_channel: e.alpha_channel,
    transparent_pixels: e.transparent_pixels,
    sha256: e.sha256,
    candidate_role: e.candidate_role,
    variant_theme: e.variant_theme,
    kind: e.kind,
    proposed_slot: e.proposed_slot,
    group_id: e.group_id,
    provenance: { source_id: e.provenance.source_id, source_url: e.provenance.source_url },
    rights_status: e.rights_status,
    status: e.status,
    notes: e.notes,
  };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(offset, offset + 32768)));
  }
  return btoa(binary);
}

export async function prepareArtwork(
  policy: ReviewedPolicy,
  entries: InventoryArtwork[],
  files: Partial<Record<ArtworkTheme, File>>,
): Promise<Partial<Record<ArtworkTheme, { entry: InventoryArtwork; base64: string }>>> {
  const themes = policyThemes(policy);
  if (Object.keys(files).some((key) => !themes.includes(key as ArtworkTheme))) {
    throw new Error("Unexpected artwork variant.");
  }
  // Check every size and entry before reading or encoding any master.
  const inputs = themes.map((theme) => {
    const entry = matchingEntry(policy, theme, entries);
    const file = files[theme];
    if (
      !file ||
      file.size < 1 ||
      file.size > MASTER_LIMIT ||
      file.size !== entry.byte_size ||
      file.name !== entry.file_name
    ) {
      throw new Error(`${theme}: choose the matching master file (maximum 16 MiB).`);
    }
    return { theme, entry, file };
  });
  const verified: { theme: ArtworkTheme; entry: InventoryArtwork; bytes: Uint8Array }[] = [];
  for (const { theme, entry, file } of inputs) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    if (hex !== entry.sha256) throw new Error(`${theme}: master SHA-256 does not match inventory.`);
    verified.push({ theme, entry, bytes });
  }
  const result: Partial<Record<ArtworkTheme, { entry: InventoryArtwork; base64: string }>> = {};
  for (const { theme, entry, bytes } of verified)
    result[theme] = { entry, base64: toBase64(bytes) };
  return result;
}

// The asset identity is recorded in the canonical provenance reference. A failed
// scan must keep retry locked, including if pagination is inconsistent.
export async function findPolicyVersions(
  policy: ReviewedPolicy,
): Promise<{ assetId: number; versionId: number }[]> {
  const identity = policy.document.artwork.identity;
  const matches: { assetId: number; versionId: number }[] = [];
  let after: number | undefined;
  do {
    const page = await getArtworkAssets(after);
    for (const asset of page.results) {
      if (asset.provenance_source_ref.split("|", 1)[0] !== identity) continue;
      const detail = await getArtworkAsset(asset.id);
      for (const version of detail.versions) {
        if (version.policy_id === policy.id && ["draft", "approved"].includes(version.status)) {
          matches.push({ assetId: asset.id, versionId: version.id });
        }
      }
    }
    if (page.next === null) break;
    if (!Number.isInteger(page.next) || page.next <= (after ?? 0))
      throw new Error("Library pagination could not be verified.");
    after = page.next;
  } while (true);
  return matches;
}
