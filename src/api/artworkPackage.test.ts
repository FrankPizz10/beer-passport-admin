import { createHash } from "crypto";
import { getArtworkAsset, getArtworkAssets, ReviewedPolicy, InventoryArtwork } from "./artwork";
import {
  findPolicyVersions,
  MASTER_LIMIT,
  parseInventory,
  policyThemes,
  prepareArtwork,
} from "./artworkPackage";

jest.mock("./artwork", () => ({ getArtworkAsset: jest.fn(), getArtworkAssets: jest.fn() }));

const bytes = new Uint8Array([1, 2, 3]);
const hash = createHash("sha256").update(bytes).digest("hex");
const policy: ReviewedPolicy = {
  id: 4,
  sha256: "a".repeat(64),
  registered_by: "owner",
  document: {
    artwork: {
      identity: "UI-01",
      title: "Icon",
      role: "icon",
      provenance: { kind: "owner_confirmed", sourceId: "owner-record", sourceUrl: null },
      variants: { day: { sha256: hash, sourceId: "source", slot: "screen.icon" } },
    },
    slots: { "screen.icon": { role: "icon", width: 1, height: 1, fit: "contain" } },
  },
};
const entry: InventoryArtwork = {
  asset_id: `sha256:${hash}`,
  relative_path: "icons/day.png",
  file_name: "day.png",
  byte_size: 3,
  format: "png",
  width: 10,
  height: 10,
  alpha_channel: true,
  transparent_pixels: null,
  sha256: hash,
  candidate_role: "icon",
  variant_theme: "day",
  kind: "individual",
  proposed_slot: "screen.icon",
  group_id: null,
  provenance: { source_id: "source", source_url: null },
  rights_status: "owned",
  status: "approved",
  notes: null,
};
const read = jest.fn(async () => bytes.buffer);
const file = { name: "day.png", size: 3, arrayBuffer: read } as unknown as File;
const originalCrypto = global.crypto;

beforeEach(() => {
  jest.resetAllMocks();
  read.mockImplementation(async () => bytes.buffer);
  Object.defineProperty(global, "crypto", {
    configurable: true,
    value: {
      subtle: {
        digest: async (_algorithm: string, data: Uint8Array) => {
          const digest = createHash("sha256").update(data).digest();
          return Uint8Array.from(digest).buffer;
        },
      },
    },
  });
});
afterAll(() =>
  Object.defineProperty(global, "crypto", { configurable: true, value: originalCrypto }),
);

test("uses policy variants and preserves inventory provenance when encoding", async () => {
  expect(policyThemes(policy)).toEqual(["day"]);
  expect(parseInventory(JSON.stringify({ schema_version: 1, assets: [entry] }))).toEqual([entry]);
  expect(await prepareArtwork(policy, [entry], { day: file })).toEqual({
    day: { entry, base64: "AQID" },
  });
});

test.each([
  { status: "candidate" },
  { variant_theme: "night" },
  { rights_status: "licensed" },
  { candidate_role: "scene" },
  { proposed_slot: "other.slot" },
  { relative_path: "../day.png" },
  { provenance: { source_id: "different", source_url: null } },
  { width: 8193 },
])("rejects mismatched inventory %p before reading masters", async (change) => {
  await expect(prepareArtwork(policy, [{ ...entry, ...change }], { day: file })).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

test("rejects oversized files and unexpected variants before reading", async () => {
  await expect(
    prepareArtwork(policy, [entry], { day: { ...file, size: MASTER_LIMIT + 1 } as File }),
  ).rejects.toThrow(/16 MiB/);
  await expect(prepareArtwork(policy, [entry], { day: file, night: file })).rejects.toThrow(
    /Unexpected/,
  );
  expect(read).not.toHaveBeenCalled();
});

test("rejects a changed master and duplicate entries", async () => {
  await expect(prepareArtwork(policy, [entry, entry], { day: file })).rejects.toThrow(
    /one matching/,
  );
  read.mockResolvedValueOnce(new Uint8Array([4, 5, 6]).buffer);
  await expect(prepareArtwork(policy, [entry], { day: file })).rejects.toThrow(/SHA-256/);
});

test("requires every policy variant and strips non-inventory fields", async () => {
  const expanded: ReviewedPolicy = {
    ...policy,
    document: {
      ...policy.document,
      artwork: {
        ...policy.document.artwork,
        variants: {
          day: policy.document.artwork.variants.day,
          night: policy.document.artwork.variants.day,
          transparent: policy.document.artwork.variants.day,
          other: policy.document.artwork.variants.day,
        },
      },
    },
  };
  const entries = ["day", "night", "transparent", "other"].map((theme) => ({
    ...entry,
    variant_theme: theme,
    untrusted_extra: "discard",
  }));
  await expect(prepareArtwork(expanded, entries, { day: file })).rejects.toThrow(/night/);
  expect(read).not.toHaveBeenCalled();
  const prepared = await prepareArtwork(expanded, entries, {
    day: file,
    night: file,
    transparent: file,
    other: file,
  });
  expect(Object.keys(prepared)).toEqual(["day", "night", "transparent", "other"]);
  expect(prepared.day?.entry).not.toHaveProperty("untrusted_extra");
});

test("checks all library pages for reusable policy versions", async () => {
  (getArtworkAssets as jest.Mock)
    .mockResolvedValueOnce({ results: [], next: 5 })
    .mockResolvedValueOnce({
      results: [{ id: 8, provenance_source_ref: "UI-01|record" }],
      next: null,
    });
  (getArtworkAsset as jest.Mock).mockResolvedValue({
    versions: [
      { id: 9, policy_id: 4, status: "draft" },
      { id: 10, policy_id: 4, status: "retired" },
    ],
  });
  expect(await findPolicyVersions(policy)).toEqual([{ assetId: 8, versionId: 9 }]);
  expect(getArtworkAssets).toHaveBeenLastCalledWith(5);
});

test("fails closed when library pagination does not advance", async () => {
  (getArtworkAssets as jest.Mock).mockResolvedValue({ results: [], next: 5 });
  await expect(findPolicyVersions(policy)).rejects.toThrow(/pagination/);
});
