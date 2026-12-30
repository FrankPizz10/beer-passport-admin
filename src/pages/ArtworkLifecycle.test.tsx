import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { ArtworkAssetPage, ArtworkVersionPage } from "./ArtworkPages";
import {
  changeArtworkAsset,
  changeArtworkVersion,
  getArtworkAsset,
  getArtworkVersion,
} from "../api/artwork";
import { ApiError } from "../api/client";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({
  changeArtworkAsset: jest.fn(),
  changeArtworkVersion: jest.fn(),
  getArtworkAsset: jest.fn(),
  getArtworkVersion: jest.fn(),
}));

const asset = {
  id: 3,
  title: "Amber",
  role: "beer",
  status: "approved",
  versions: [
    { id: 8, version_number: 2, status: "draft", policy_id: 4 },
    { id: 7, version_number: 1, status: "approved", policy_id: 4 },
    { id: 6, version_number: 0, status: "retired", policy_id: 4 },
    { id: 5, version_number: 1, status: "superseded", policy_id: 4 },
  ],
  assignments: [{ id: 9, version_id: 7, role: "beer", status: "published", beer_id: 12 }],
  lifecycleEvents: [],
};
const version = {
  ...asset.versions[0],
  asset_id: 3,
  asset,
  policy: { id: 4, sha256: "digest" },
  variants: [],
  assignments: [],
  lifecycleEvents: [],
};
function open(role: string, kind: "asset" | "version") {
  return render(
    <MemoryRouter
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
      initialEntries={[`/artwork/${kind === "asset" ? "assets/3" : "versions/8"}`]}
    >
      <Routes>
        <Route element={<Outlet context={{ role }} />}>
          <Route path="/artwork/assets/:id" element={<ArtworkAssetPage />} />
          <Route path="/artwork/versions/:id" element={<ArtworkVersionPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
async function clickAndSettle(element: HTMLElement) {
  // Flush the asynchronous mutation and subsequent refresh together.
  // eslint-disable-next-line testing-library/no-unnecessary-act
  await act(async () => {
    fireEvent.click(element);
  });
}
beforeEach(() => {
  jest.resetAllMocks();
  (getArtworkAsset as jest.Mock).mockResolvedValue(asset);
  (getArtworkVersion as jest.Mock).mockResolvedValue(version);
});

test("granted admins can inspect but cannot mutate", async () => {
  open("admin", "version");
  expect(await screen.findByText("digest")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /approve|retire|restore/i })).toBeNull();
  expect(screen.queryByRole("button", { name: "Create draft" })).toBeNull();
});

test("owners can create drafts from version details", async () => {
  (getArtworkVersion as jest.Mock).mockResolvedValue({
    ...version,
    asset: { ...asset, role: "scene" },
  });
  open("owner", "version");
  expect(
    await screen.findByRole("heading", { name: "Create draft assignment" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Create draft" })).toBeDisabled();
});

test("approval confirms consequences, refreshes and displays updated history", async () => {
  (changeArtworkVersion as jest.Mock).mockResolvedValue({ revision: "2" });
  (getArtworkVersion as jest.Mock).mockResolvedValueOnce(version).mockResolvedValueOnce({
    ...version,
    status: "approved",
    lifecycleEvents: [
      {
        id: 1,
        action: "version_approved",
        from_status: "draft",
        to_status: "approved",
        actor_uid: "owner",
        created_at: "today",
      },
    ],
  });
  open("owner", "version");
  fireEvent.click(await screen.findByRole("button", { name: "Approve version" }));
  expect(screen.getByText(/does not publish/)).toBeInTheDocument();
  expect(screen.getByText(/Assignment #9 · Beer 12/)).toBeInTheDocument();
  expect(changeArtworkVersion).not.toHaveBeenCalled();
  await clickAndSettle(screen.getByRole("button", { name: "Confirm approve version" }));
  expect(await screen.findByText("version_approved")).toBeInTheDocument();
  expect(changeArtworkVersion).toHaveBeenCalledWith(8, "approve");
  expect(getArtworkAsset).toHaveBeenCalledTimes(2);
});

test("asset restoration requires an eligible historical version and confirmation", async () => {
  (getArtworkAsset as jest.Mock).mockResolvedValue({ ...asset, status: "retired" });
  (changeArtworkAsset as jest.Mock).mockResolvedValue({ revision: "3" });
  open("owner", "asset");
  fireEvent.click(await screen.findByRole("button", { name: "Restore asset" }));
  const confirm = screen.getByRole("button", { name: "Confirm restore asset" });
  expect(confirm).toBeDisabled();
  const select = screen.getByLabelText("Historical version");
  expect(screen.queryByRole("option", { name: /#6/ })).toBeNull();
  fireEvent.change(select, { target: { value: "7" } });
  await clickAndSettle(confirm);
  await waitFor(() => expect(changeArtworkAsset).toHaveBeenCalledWith(3, "restore", 7));
  await screen.findByText("Lifecycle action completed.");
});

test("restoring a historical version displays the server's superseded result", async () => {
  const historical = { ...version, id: 6, status: "retired" };
  (getArtworkVersion as jest.Mock).mockResolvedValueOnce(historical).mockResolvedValueOnce({
    ...historical,
    status: "superseded",
    lifecycleEvents: [
      {
        id: 2,
        action: "version_restored",
        from_status: "retired",
        to_status: "superseded",
        actor_uid: "owner",
        created_at: "today",
      },
    ],
  });
  (changeArtworkVersion as jest.Mock).mockResolvedValue({ revision: "6" });
  open("owner", "version");
  fireEvent.click(await screen.findByRole("button", { name: "Restore version" }));
  expect(screen.getByText(/A current approval is preserved/)).toBeInTheDocument();
  await clickAndSettle(screen.getByRole("button", { name: "Confirm restore version" }));
  expect(await screen.findByText("version_restored")).toBeInTheDocument();
  expect(screen.getByText("Lifecycle status: superseded")).toBeInTheDocument();
  expect(changeArtworkVersion).toHaveBeenCalledTimes(1);
  expect(changeArtworkAsset).not.toHaveBeenCalled();
});

test.each([
  [409, /state changed/],
  [403, /Access denied/],
  [422, /integrity verification failed/],
  [503, /storage is unavailable/],
  [0, /outcome is uncertain/],
])("failure %s refreshes before renewed confirmation", async (status, message) => {
  (changeArtworkVersion as jest.Mock).mockRejectedValue(
    status ? new ApiError(status, "failure") : new Error("network"),
  );
  open("owner", "version");
  fireEvent.click(await screen.findByRole("button", { name: "Approve version" }));
  await clickAndSettle(screen.getByRole("button", { name: "Confirm approve version" }));
  expect(await screen.findByText(message)).toBeInTheDocument();
  await waitFor(() => expect(getArtworkVersion).toHaveBeenCalledTimes(2));
  expect(changeArtworkVersion).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Confirm approve version" })).toBeNull();
});

test("failed refresh locks actions until an explicit successful reload", async () => {
  (changeArtworkVersion as jest.Mock).mockRejectedValue(new Error("network"));
  (getArtworkVersion as jest.Mock)
    .mockResolvedValueOnce(version)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(version);
  open("owner", "version");
  fireEvent.click(await screen.findByRole("button", { name: "Approve version" }));
  await clickAndSettle(screen.getByRole("button", { name: "Confirm approve version" }));
  const reload = await screen.findByRole("button", { name: "Reload state" });
  expect(screen.getByRole("button", { name: "Approve version" })).toBeDisabled();
  await clickAndSettle(reload);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Approve version" })).toBeEnabled(),
  );
  expect(changeArtworkVersion).toHaveBeenCalledTimes(1);
});

test.each([
  ["approved", "Retire version", "retire"],
  ["retired", "Restore version", "restore"],
])("version %s supports confirmed transition", async (status, label, action) => {
  (getArtworkVersion as jest.Mock).mockResolvedValue({ ...version, status });
  (changeArtworkVersion as jest.Mock).mockResolvedValue({ revision: "4" });
  open("owner", "version");
  fireEvent.click(await screen.findByRole("button", { name: label }));
  await clickAndSettle(screen.getByRole("button", { name: `Confirm ${label.toLowerCase()}` }));
  await waitFor(() => expect(changeArtworkVersion).toHaveBeenCalledWith(8, action));
});

test("asset retirement confirms without changing assignments", async () => {
  (changeArtworkAsset as jest.Mock).mockResolvedValue({ revision: "5" });
  open("owner", "asset");
  fireEvent.click(await screen.findByRole("button", { name: "Retire asset" }));
  expect(screen.getByText(/Historical references and existing published pins/)).toBeInTheDocument();
  await clickAndSettle(screen.getByRole("button", { name: "Confirm retire asset" }));
  await waitFor(() => expect(changeArtworkAsset).toHaveBeenCalledWith(3, "retire"));
});

test("unreviewed drafts and retired assets do not offer invalid version transitions", async () => {
  (getArtworkVersion as jest.Mock).mockResolvedValue({ ...version, policy: null });
  (getArtworkAsset as jest.Mock).mockResolvedValue({ ...asset, status: "retired", versions: [] });
  open("owner", "version");
  expect(
    await screen.findByText("No lifecycle actions available in the current state."),
  ).toBeInTheDocument();
});
