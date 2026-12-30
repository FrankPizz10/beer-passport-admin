import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ArtworkAssignmentEditor, AssignmentHistory } from "./ArtworkAssignments";
import { createArtworkAssignment, getArtworkAssignment } from "../api/artwork";
import { searchArtworkTargets } from "../api/artworkAssignments";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({
  createArtworkAssignment: jest.fn(),
  getArtworkAssignment: jest.fn(),
}));
jest.mock("../api/artworkAssignments", () => ({
  ...jest.requireActual("../api/artworkAssignments"),
  searchArtworkTargets: jest.fn(),
}));

const asset = { id: 3, role: "scene", status: "approved" } as any;
const version = { id: 8, version_number: 2, status: "approved" } as any;
const draft = {
  id: 9,
  asset_id: 3,
  version_id: 8,
  status: "draft",
  role: "scene",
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
const refresh = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  refresh.mockResolvedValue(undefined);
  (searchArtworkTargets as jest.Mock).mockResolvedValue([{ id: 12, name: "Amber" }]);
  (createArtworkAssignment as jest.Mock).mockResolvedValue(draft);
});

async function selectBeer() {
  fireEvent.change(screen.getByLabelText("Search catalog"), { target: { value: "Amber" } });
  fireEvent.click(screen.getByRole("button", { name: "Search targets" }));
  await screen.findByRole("option", { name: "Amber (#12)" });
  fireEvent.change(screen.getByLabelText("Catalog target"), { target: { value: "12" } });
}

test("creates a typed draft with placement and refreshes authoritative state", async () => {
  render(<ArtworkAssignmentEditor asset={asset} version={version} refresh={refresh} />);
  expect(screen.getByRole("button", { name: "Create draft" })).toBeDisabled();
  await selectBeer();
  fireEvent.change(screen.getByLabelText("Focal X"), { target: { value: "0.25" } });
  fireEvent.change(screen.getByLabelText("Focal Y"), { target: { value: "0.75" } });
  fireEvent.change(screen.getByLabelText("Scrim"), { target: { value: "surface" } });
  fireEvent.change(screen.getByLabelText("Matte"), { target: { value: "day_card" } });
  fireEvent.change(screen.getByLabelText("Exception reason"), {
    target: { value: "Reviewed crop" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
  await screen.findByText(/Draft assignment #9 created/);
  expect(createArtworkAssignment).toHaveBeenCalledWith({
    assetId: 3,
    versionId: 8,
    target: { type: "beer", id: 12 },
    placement: { focal_point: { x: 0.25, y: 0.75 }, scrim: "surface", matte: "day_card" },
    exceptionReason: "Reviewed crop",
  });
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("global slots are filtered by role and non-scene fields are hidden", () => {
  render(
    <ArtworkAssignmentEditor
      asset={{ ...asset, role: "passport" }}
      version={version}
      refresh={refresh}
    />,
  );
  expect(screen.getByLabelText("Target type")).toHaveValue("global");
  expect(screen.getByRole("option", { name: "passport.cover" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "home.hero" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Target ID"), { target: { value: "passport.cover" } });
  expect(screen.queryByLabelText("Focal X")).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Scrim")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Matte")).toBeInTheDocument();
});

test("incomplete scene coordinates never submit", async () => {
  render(<ArtworkAssignmentEditor asset={asset} version={version} refresh={refresh} />);
  await selectBeer();
  fireEvent.change(screen.getByLabelText("Focal X"), { target: { value: "0.2" } });
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
  expect(screen.getByRole("status")).toHaveTextContent("both focal coordinates");
  expect(createArtworkAssignment).not.toHaveBeenCalled();
});

test.each(["scene", "glassware", "collection_stamp", "avatar", "passport", "icon", "screen_art"])(
  "shows only placement controls allowed for %s",
  (role) => {
    render(
      <ArtworkAssignmentEditor asset={{ ...asset, role }} version={version} refresh={refresh} />,
    );
    expect(screen.getByLabelText("Matte")).toBeInTheDocument();
    for (const label of ["Focal X", "Focal Y", "Scrim"]) {
      expect(Boolean(screen.queryByLabelText(label))).toBe(role === "scene");
    }
    for (const label of ["Foreground anchor", "Foreground scale"]) {
      expect(Boolean(screen.queryByLabelText(label))).toBe(role === "glassware");
    }
  },
);

test("switching target and artwork contexts clears placement", async () => {
  const { rerender } = render(
    <ArtworkAssignmentEditor asset={asset} version={version} refresh={refresh} />,
  );
  await selectBeer();
  fireEvent.change(screen.getByLabelText("Focal X"), { target: { value: "0.4" } });
  fireEvent.change(screen.getByLabelText("Scrim"), { target: { value: "surface" } });
  fireEvent.change(screen.getByLabelText("Matte"), { target: { value: "day_card" } });
  fireEvent.change(screen.getByLabelText("Target type"), { target: { value: "style" } });
  expect(screen.getByLabelText("Focal X")).toHaveValue(null);
  expect(screen.getByLabelText("Scrim")).toHaveValue("");
  expect(screen.getByLabelText("Matte")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Focal X"), { target: { value: "0.8" } });
  rerender(
    <ArtworkAssignmentEditor
      asset={{ ...asset, id: 4, role: "glassware" }}
      version={version}
      refresh={refresh}
    />,
  );
  expect(screen.queryByLabelText("Focal X")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Foreground scale")).toHaveValue(null);
  expect(screen.getByLabelText("Matte")).toHaveValue("");
  await selectBeer();
  fireEvent.change(screen.getByLabelText("Foreground anchor"), {
    target: { value: "bottom_left" },
  });
  fireEvent.change(screen.getByLabelText("Foreground scale"), { target: { value: "1.2" } });
  fireEvent.change(screen.getByLabelText("Matte"), { target: { value: "night_card" } });
  (createArtworkAssignment as jest.Mock).mockResolvedValue({ ...draft, asset_id: 4 });
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
  await screen.findByText(/Draft assignment #9 created/);
  expect(createArtworkAssignment).toHaveBeenCalledWith({
    assetId: 4,
    versionId: 8,
    target: { type: "beer", id: 12 },
    placement: { foreground_anchor: "bottom_left", foreground_scale: 1.2, matte: "night_card" },
  });
});

test("empty placement leaves server defaults intact", async () => {
  render(<ArtworkAssignmentEditor asset={asset} version={version} refresh={refresh} />);
  await selectBeer();
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
  await screen.findByText(/Draft assignment #9 created/);
  expect(createArtworkAssignment).toHaveBeenCalledWith({
    assetId: 3,
    versionId: 8,
    target: { type: "beer", id: 12 },
  });
});

test("uncertain creation refreshes and locks until reviewed, without retry", async () => {
  (createArtworkAssignment as jest.Mock).mockRejectedValue(new Error("offline"));
  render(<ArtworkAssignmentEditor asset={asset} version={version} refresh={refresh} />);
  await selectBeer();
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
  await screen.findByText(/outcome is uncertain/);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Create draft" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "I reviewed the refreshed assignments" }));
  expect(screen.getByRole("button", { name: "Create draft" })).toBeDisabled();
  expect(createArtworkAssignment).toHaveBeenCalledTimes(1);
});

test("failed refresh keeps creation locked until a successful reload", async () => {
  refresh.mockRejectedValueOnce(new Error("offline"));
  render(<ArtworkAssignmentEditor asset={asset} version={version} refresh={refresh} />);
  await selectBeer();
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));
  await screen.findByText(/Could not reload assignments/);
  expect(
    screen.queryByRole("button", { name: "I reviewed the refreshed assignments" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Reload assignments" }));
  await screen.findByRole("button", { name: "I reviewed the refreshed assignments" });
  expect(createArtworkAssignment).toHaveBeenCalledTimes(1);
});

test("history loads authoritative events", async () => {
  (getArtworkAssignment as jest.Mock).mockResolvedValue({
    ...draft,
    events: [
      {
        id: 1,
        event: "created",
        actor_uid: "owner",
        previous_version_id: null,
        new_version_id: 8,
        created_at: "today",
        note: null,
      },
    ],
  });
  render(
    <>
      <AssignmentHistory items={[draft]} />
    </>,
  );
  expect(screen.getByText(/Beer 12 · scene · version #8 · draft/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Inspect assignment #9" }));
  expect(await screen.findByText(/today · created · owner/)).toBeInTheDocument();
  expect(getArtworkAssignment).toHaveBeenCalledWith(9);
});
