import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "../Firebase/firebase";
import {
  getArtworkResolution,
  getArtworkAsset,
  getArtworkVersion,
  getArtworkPreview,
  ArtworkVersionDetail,
} from "../api/artwork";
import { ApiError } from "../api/client";
import fixture from "../artwork/fixtures/composition-v1.json";
import { Resolution } from "../artwork/composition";
import { ArtworkCompositionPreview } from "./ArtworkCompositionPreview";

jest.mock("firebase/auth", () => ({ onAuthStateChanged: jest.fn() }));
jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({
  getArtworkResolution: jest.fn(),
  getArtworkAsset: jest.fn(),
  getArtworkVersion: jest.fn(),
  getArtworkPreview: jest.fn(),
}));
const art = fixture.examples[0].artwork as unknown as Resolution;
const version = {
  id: 110,
  asset_id: 10,
  version_number: 1,
  asset: { role: "scene" },
  variants: [
    {
      variant: "day",
      alpha_channel: false,
      derivatives: [{ id: 1, ...art.scene!.derivatives[0], byte_size: 50 }],
    },
  ],
} as unknown as ArtworkVersionDetail;
let listener: (user: unknown) => void;
const revoke = jest.fn();
const oldCreate = URL.createObjectURL;
const oldRevoke = URL.revokeObjectURL;
beforeEach(() => {
  jest.resetAllMocks();
  Object.assign(auth, { currentUser: { uid: "admin" } });
  (onAuthStateChanged as jest.Mock).mockImplementation((_a, cb) => {
    listener = cb;
    return jest.fn();
  });
  URL.createObjectURL = jest.fn(() => "blob:private");
  URL.revokeObjectURL = revoke;
  (getArtworkResolution as jest.Mock).mockImplementation(async (_target, _role, theme) => ({
    ...art,
    theme,
  }));
  (getArtworkAsset as jest.Mock).mockResolvedValue({ versions: [{ id: 110, version_number: 1 }] });
  (getArtworkVersion as jest.Mock).mockResolvedValue(version);
  (getArtworkPreview as jest.Mock).mockResolvedValue({
    blob: new Blob(["image"]),
    expiresAt: Date.now() + 120000,
  });
});
afterEach(() => {
  URL.createObjectURL = oldCreate;
  URL.revokeObjectURL = oldRevoke;
});

test("switches theme and width and displays effective fallback and placement", async () => {
  render(<ArtworkCompositionPreview target={{ type: "beer", id: 1 }} role="scene" />);
  await screen.findByText(/Theme fallback: day_for_night/);
  fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "night" } });
  fireEvent.change(screen.getByLabelText("Mobile width"), { target: { value: "320" } });
  await waitFor(() =>
    expect(getArtworkResolution).toHaveBeenCalledWith(
      { type: "beer", id: 1 },
      "scene",
      "night",
      expect.any(AbortSignal),
    ),
  );
  await screen.findByText(/Narrow layout/);
  fireEvent.change(screen.getByLabelText("Surface"), { target: { value: "beer_detail" } });
  await screen.findByLabelText("beer_detail composition");
  expect(screen.getAllByText(/Placement:/).length).toBeGreaterThan(0);
});

test.each([
  ["day", 320],
  ["day", 390],
  ["night", 320],
  ["night", 390],
] as const)("renders the global scene at %s / %i pt", async (theme, width) => {
  const globalArt = fixture.examples.find((e) => e.name === "global_global.scene.default")!
    .artwork as unknown as Resolution;
  const derivative = {
    id: 7,
    slot_class: "global.scene.default",
    width: 400,
    height: 300,
    format: "png",
    sha256: "a".repeat(64),
    byte_size: 50,
  };
  const pin = {
    ...globalArt.scene!,
    asset_id: 60,
    version: 1,
    variant: theme,
    derivatives: [derivative],
  };
  (getArtworkResolution as jest.Mock).mockImplementation(async () => ({
    ...globalArt,
    theme,
    scene: pin,
  }));
  (getArtworkAsset as jest.Mock).mockResolvedValue({ versions: [{ id: 160, version_number: 1 }] });
  (getArtworkVersion as jest.Mock).mockResolvedValue({
    id: 160,
    asset_id: 60,
    version_number: 1,
    variants: [{ variant: theme, derivatives: [derivative] }],
  });
  render(
    <ArtworkCompositionPreview
      target={{ type: "global", id: "global.scene.default" }}
      role="scene"
    />,
  );
  fireEvent.change(screen.getByLabelText("Theme"), { target: { value: theme } });
  fireEvent.change(screen.getByLabelText("Mobile width"), { target: { value: String(width) } });
  const canvas = await screen.findByLabelText("scene_default composition");
  expect(canvas).toHaveStyle({ width: `${width}px` });
  expect(canvas).toHaveClass(`composition-${theme}`);
  await waitFor(() =>
    expect(getArtworkPreview).toHaveBeenCalledWith(
      expect.objectContaining({ assetId: 60, versionId: 160, variant: theme, derivative }),
      expect.any(AbortSignal),
    ),
  );
  expect(getArtworkResolution).toHaveBeenCalledWith(
    { type: "global", id: "global.scene.default" },
    "scene",
    theme,
    expect.any(AbortSignal),
  );
});

test("draft preview substitutes without publication and respects private access failure", async () => {
  (getArtworkPreview as jest.Mock).mockRejectedValue(new ApiError(403, "denied"));
  render(
    <ArtworkCompositionPreview
      target={{ type: "beer", id: 1 }}
      role="scene"
      draft={{ version, placement: { focal_point: { x: 0.2, y: 0.3 } } }}
    />,
  );
  await screen.findByText(/Artwork access denied/);
  expect(screen.getByText(/Composition preview · Draft/)).toBeInTheDocument();
  expect(screen.getByText(/Direct draft assignment/)).toBeInTheDocument();
  expect(screen.getByText(/"x":0.2/)).toBeInTheDocument();
});

test("draft preview requests the PNG derivative even when another format is closer in width", async () => {
  const png = { ...version.variants[0].derivatives[0], id: 1, width: 800 };
  const mixed = {
    ...version,
    variants: [
      {
        ...version.variants[0],
        derivatives: [{ ...png, id: 2, format: "webp", width: 390 }, png],
      },
    ],
  };
  render(
    <ArtworkCompositionPreview
      target={{ type: "beer", id: 1 }}
      role="scene"
      draft={{ version: mixed, placement: {} }}
    />,
  );
  await waitFor(() =>
    expect(getArtworkPreview).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: mixed.id, derivative: png }),
      expect.any(AbortSignal),
    ),
  );
});

test("revokes private images on logout and handles resolution denial", async () => {
  render(<ArtworkCompositionPreview target={{ type: "beer", id: 1 }} role="scene" />);
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
  Object.assign(auth, { currentUser: null });
  listener(null);
  await screen.findByText(/Sign in to view artwork/);
  expect(revoke).toHaveBeenCalledWith("blob:private");
});

test("reports forbidden resolution without loading private derivatives", async () => {
  (getArtworkResolution as jest.Mock).mockRejectedValue(new ApiError(403, "denied"));
  render(<ArtworkCompositionPreview target={{ type: "beer", id: 1 }} role="scene" />);
  await screen.findByText("Artwork access denied.");
  expect(getArtworkPreview).not.toHaveBeenCalled();
});
