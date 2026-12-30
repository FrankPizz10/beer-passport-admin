import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { ArtworkAssetPage, ArtworkLibraryPage, ArtworkVersionPage } from "./ArtworkPages";
import { getArtworkAsset, getArtworkAssets, getArtworkVersion } from "../api/artwork";
import { ApiError } from "../api/client";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({
  getArtworkAsset: jest.fn(),
  getArtworkAssets: jest.fn(),
  getArtworkVersion: jest.fn(),
}));

const asset = {
  id: 3,
  title: "Amber",
  role: "beer",
  status: "approved",
  provenance_source_kind: "licensed",
  provenance_source_ref: "catalog-3",
  rights_status: "confirmed",
  created_at: "",
  updated_at: "",
};
const version = { id: 8, version_number: 2, status: "draft", policy_id: 4 };
const event = {
  id: 1,
  action: "ingest",
  from_status: null,
  to_status: "draft",
  actor_uid: "owner",
  created_at: "2026-12-01",
};
const assignment = {
  id: 9,
  role: "beer",
  asset_id: 3,
  version_id: 8,
  status: "draft",
  beer_id: 12,
  style_id: null,
  category_id: null,
  brewery_id: null,
  collection_id: null,
  avatar_id: null,
  global_slot: null,
  placement: {},
  exception_reason: null,
};

function renderRoute(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/artwork" element={<ArtworkLibraryPage />} />
        <Route path="/admin/artwork/assets/:id" element={<ArtworkAssetPage />} />
        <Route path="/admin/artwork/versions/:id" element={<ArtworkVersionPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => jest.resetAllMocks());

test("library loads cursor pages and returns to the previous page", async () => {
  (getArtworkAssets as jest.Mock)
    .mockResolvedValueOnce({ results: [asset], next: 3 })
    .mockResolvedValueOnce({ results: [{ ...asset, id: 5, title: "Lager" }], next: null })
    .mockResolvedValueOnce({ results: [asset], next: 3 });
  renderRoute("/admin/artwork");
  expect(screen.getByRole("status")).toHaveTextContent("Loading");
  expect(await screen.findByRole("link", { name: "#3 Amber" })).toHaveAttribute(
    "href",
    "/admin/artwork/assets/3",
  );
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByRole("link", { name: "#5 Lager" })).toBeInTheDocument();
  expect(getArtworkAssets).toHaveBeenLastCalledWith(3);
  expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  expect(await screen.findByRole("link", { name: "#3 Amber" })).toBeInTheDocument();
  expect(getArtworkAssets).toHaveBeenLastCalledWith(undefined);
});

test("empty and denied libraries do not expose artwork", async () => {
  (getArtworkAssets as jest.Mock).mockResolvedValueOnce({ results: [], next: null });
  const view = renderRoute("/admin/artwork");
  expect(await screen.findByText("No artwork assets found.")).toBeInTheDocument();
  view.unmount();
  (getArtworkAssets as jest.Mock).mockRejectedValueOnce(
    new ApiError(403, "You do not have access to artwork."),
  );
  renderRoute("/admin/artwork");
  expect(await screen.findByRole("alert")).toHaveTextContent("You do not have access");
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
});

test("asset and version details show contract metadata without mutation controls", async () => {
  (getArtworkAsset as jest.Mock).mockResolvedValue({
    ...asset,
    versions: [version],
    assignments: [assignment],
    lifecycleEvents: [event],
  });
  const view = renderRoute("/admin/artwork/assets/3");
  expect(await screen.findByRole("heading", { name: "Asset #3: Amber" })).toBeInTheDocument();
  expect(screen.getByText("catalog-3")).toBeInTheDocument();
  expect(screen.getByText("confirmed")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Version 2 (#8)" })).toHaveAttribute(
    "href",
    "/admin/artwork/versions/8",
  );
  expect(screen.getByText("Beer 12")).toBeInTheDocument();
  expect(screen.getByText("ingest")).toBeInTheDocument();
  view.unmount();
  (getArtworkVersion as jest.Mock).mockResolvedValue({
    ...version,
    asset_id: 3,
    asset,
    policy: { id: 4, sha256: "policy-digest" },
    variants: [
      {
        id: 2,
        variant: "day",
        width: 100,
        height: 200,
        alpha_channel: true,
        master_sha256: "master-digest",
        derivatives: [
          {
            id: 7,
            slot_class: "card",
            width: 50,
            height: 100,
            format: "webp",
            byte_size: 500,
            sha256: "derivative-digest",
          },
        ],
      },
    ],
    assignments: [assignment],
    lifecycleEvents: [event],
  });
  renderRoute("/admin/artwork/versions/8");
  expect(await screen.findByText("policy-digest")).toBeInTheDocument();
  expect(screen.getByText("day")).toBeInTheDocument();
  expect(screen.getByText("50 × 100")).toBeInTheDocument();
  expect(screen.getByText("derivative-digest")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /approve|publish|upload|rollback/i }),
  ).not.toBeInTheDocument();
});

test("invalid IDs do not call the API and failures can be retried", async () => {
  const view = renderRoute("/admin/artwork/assets/0");
  expect(screen.getByRole("alert")).toHaveTextContent("Invalid artwork asset ID");
  expect(getArtworkAsset).not.toHaveBeenCalled();
  view.unmount();
  (getArtworkAsset as jest.Mock)
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({
      ...asset,
      versions: [],
      assignments: [],
      lifecycleEvents: [],
    });
  renderRoute("/admin/artwork/assets/3");
  expect(await screen.findByRole("alert")).toHaveTextContent("Unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No versions recorded.")).toBeInTheDocument();
});

test.each([
  ["admin", false],
  ["owner", true],
] as const)("%s access to publication controls follows the role", async (role, canPublish) => {
  (getArtworkAsset as jest.Mock).mockResolvedValue({
    ...asset,
    role: "scene",
    versions: [version],
    assignments: [assignment],
    lifecycleEvents: [],
  });
  (getArtworkVersion as jest.Mock).mockResolvedValue({
    ...version,
    status: "approved",
    asset_id: 3,
    asset: { ...asset, role: "scene" },
    policy: null,
    variants: [],
    assignments: [{ ...assignment, role: "scene" }],
    lifecycleEvents: [],
  });
  render(
    <MemoryRouter initialEntries={["/admin/artwork/versions/8"]}>
      <Routes>
        <Route element={<Outlet context={{ role }} />}>
          <Route path="/admin/artwork/versions/:id" element={<ArtworkVersionPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "Version 2 (#8)" });
  expect(!!screen.queryByRole("button", { name: /Review publication for assignment #9/ })).toBe(
    canPublish,
  );
  expect(!!screen.queryByRole("button", { name: /Create draft/ })).toBe(canPublish);
  expect(screen.getByRole("button", { name: "Inspect assignment #9" })).toBeInTheDocument();
  expect((getArtworkAsset as jest.Mock).mock.calls.length).toBe(canPublish ? 1 : 0);
});

test.each([
  ["admin", false],
  ["owner", true],
] as const)("%s access to withdrawal and rollback follows the role", async (role, canChange) => {
  (getArtworkAsset as jest.Mock).mockResolvedValue({
    ...asset,
    role: "scene",
    status: "approved",
    versions: [version],
    assignments: [],
    lifecycleEvents: [],
  });
  (getArtworkVersion as jest.Mock).mockResolvedValue({
    ...version,
    status: "approved",
    asset_id: 3,
    asset: { ...asset, role: "scene", status: "approved" },
    policy: null,
    variants: [],
    lifecycleEvents: [],
    assignments: [
      { ...assignment, role: "scene", status: "published" },
      { ...assignment, id: 10, role: "scene", status: "retired" },
    ],
  });
  render(
    <MemoryRouter initialEntries={["/admin/artwork/versions/8"]}>
      <Routes>
        <Route element={<Outlet context={{ role }} />}>
          <Route path="/admin/artwork/versions/:id" element={<ArtworkVersionPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: "Version 2 (#8)" });
  expect(!!screen.queryByRole("button", { name: /Review withdraw/ })).toBe(canChange);
  expect(!!screen.queryByRole("button", { name: /Review rollback/ })).toBe(canChange);
  expect(screen.getByRole("button", { name: "Inspect assignment #10" })).toBeInTheDocument();
});
