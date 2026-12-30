import fixture from "./fixtures/composition-v1.json";
import specs from "./fixtures/composition-spec-v1.json";
import {
  chooseDerivative,
  containRect,
  coverCrop,
  draftArtwork,
  draftSurfaces,
  foregroundRect,
  Resolution,
  surfaceSize,
} from "./composition";
import { readDraftPlacement } from "../api/artworkAssignments";
import { ArtworkVersionDetail } from "../api/artwork";

jest.mock("../api/client", () => ({ apiGet: jest.fn() }));

test("matches D6B reference crop, contain and narrow foreground geometry", () => {
  expect(fixture.fixture_version).toBe(1);
  expect(
    coverCrop({ width: 1000, height: 500 }, { width: 390, height: 300 }, { x: 0.78, y: 0.5 }),
  ).toEqual(fixture.geometry.cover_right);
  expect(
    containRect({ width: 100, height: 200 }, { width: 56, height: 72 }, "bottom_left"),
  ).toEqual(fixture.geometry.contain_bottom_left);
  const rect = foregroundRect(
    { width: 200, height: 100 },
    { width: 320, height: 246.15384615384616 },
    { height_fraction: 0.55, inset_pt: 24 },
    {
      focal_point: { x: 0.5, y: 0.5 },
      foreground_anchor: "bottom_left",
      foreground_scale: 1,
      scrim: "none",
      matte: "none",
    },
  );
  for (const key of ["x", "y", "width", "height"] as const)
    expect(rect[key]).toBeCloseTo(fixture.geometry.detail_foreground_narrow[key]);
});

test("D6B fixtures preserve layer order, responsive bounds and fallback presentation", () => {
  const examples = fixture.examples as unknown as { name: string; artwork: Resolution }[];
  for (const { artwork } of examples) {
    expect(artwork.composition.version).toBe(1);
    for (const surface of artwork.composition.surfaces) {
      const base = specs[surface.id as keyof typeof specs];
      expect(surface.layers.map((l) => l.role)).toEqual(base.layers.map((l) => l.role));
      expect(surface.responsive).toBe(base.responsive);
    }
  }
  const direct = examples.find((e) => e.name === "beer_direct_night_transparent")!.artwork;
  const [card, detail] = direct.composition.surfaces;
  expect(card.layers.map((l) => l.role)).toEqual(["scene", "foreground"]);
  expect(surfaceSize(card, 320)).toEqual({ width: 320, height: 96 });
  expect(surfaceSize(detail, 320).height).toBeCloseTo(246.153846);
  expect(surfaceSize(detail, 390)).toEqual({ width: 390, height: 300 });
  expect(card.layers[0].presentation.fallback_matte).toBe("day_card");
  expect(card.layers[0].placement.scrim).toBe("surface");
  expect(card.layers[1].presentation.alpha_channel).toBe(true);
  expect(direct.foreground?.variant).toBe("transparent");
});

test("draft substitutions reset prior overrides, preserve other roles and never publish", () => {
  const art = fixture.examples[0].artwork as unknown as Resolution;
  const surfaces = art.composition.surfaces;
  const pin = { ...art.scene!, variant_fallback: null, variant: "night" };
  const changed = draftSurfaces(surfaces, "scene", { focal_point: { x: 0, y: 1 } }, pin, "night");
  expect(changed[0].layers[0].placement.focal_point).toEqual({ x: 0, y: 1 });
  expect(changed[0].layers[1]).toEqual(surfaces[0].layers[1]);
  expect(surfaces[0].layers[0].placement.focal_point).toEqual({ x: 0.8, y: 0.4 });
  expect(changed[0].layers[0].placement.focal_point).not.toEqual(
    surfaces[0].layers[0].placement.focal_point,
  );
});

test("draft variant selection and historical placement follow role rules", () => {
  const version = {
    id: 2,
    asset_id: 1,
    version_number: 1,
    asset: { role: "glassware" },
    variants: [
      {
        variant: "transparent",
        alpha_channel: true,
        derivatives: [
          { id: 1, width: 100, height: 200, format: "png", slot_class: "fixture", sha256: "a" },
        ],
      },
    ],
  } as unknown as ArtworkVersionDetail;
  expect(draftArtwork(version, "night")?.variant).toBe("transparent");
  expect(draftArtwork(version, "day")?.variant_fallback).toBeNull();
  expect(draftArtwork({ ...version, variants: [] }, "day")).toBeNull();
  expect(
    readDraftPlacement(
      { focal_point: { x: 2, y: 0 }, scrim: "surface", matte: "day_card" },
      "scene",
    ),
  ).toEqual({ scrim: "surface", matte: "day_card" });
  expect(
    readDraftPlacement(
      { foreground_scale: 1.2, foreground_anchor: "bottom_left", scrim: "surface" },
      "glassware",
    ),
  ).toEqual({ foreground_scale: 1.2, foreground_anchor: "bottom_left" });
  expect(
    chooseDerivative(
      [
        { width: 100, height: 50 },
        { width: 400, height: 200 },
        { width: 800, height: 400 },
      ],
      320,
    )?.width,
  ).toBe(400);
});

test("draft previews exclude non PNG and invalid sized derivatives", () => {
  const version = {
    asset_id: 1,
    asset: { role: "scene" },
    variants: [
      {
        variant: "day",
        alpha_channel: false,
        derivatives: [
          { id: 1, format: "webp", width: 400, height: 200 },
          { id: 2, format: "png", width: 0, height: 200 },
          { id: 3, format: "png", width: 800, height: 400 },
        ],
      },
    ],
  } as unknown as ArtworkVersionDetail;
  expect(draftArtwork(version, "day")?.derivatives.map((d) => d.width)).toEqual([800]);
});
