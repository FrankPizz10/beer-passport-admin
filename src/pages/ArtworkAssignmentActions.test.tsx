import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ArtworkAssignmentActions } from "./ArtworkAssignmentActions";
import {
  changeArtworkAssignment,
  getArtworkAssignment,
  getCurrentArtworkAssignment,
} from "../api/artwork";
import { ApiError } from "../api/client";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({
  changeArtworkAssignment: jest.fn(),
  getArtworkAssignment: jest.fn(),
  getCurrentArtworkAssignment: jest.fn(),
}));

const asset = { id: 3, title: "Historical art", role: "avatar", status: "approved" } as any;
const version = { id: 8, version_number: 2, status: "superseded" } as any;
const assignment = {
  id: 9,
  asset_id: 3,
  version_id: 8,
  role: "avatar",
  status: "retired",
  beer_id: null,
  style_id: null,
  category_id: null,
  brewery_id: null,
  collection_id: null,
  avatar_id: "AV-01",
  global_slot: null,
  placement: {},
  exception_reason: null,
  events: [],
};
const pin = {
  id: 42,
  assetId: 7,
  versionId: 10,
  versionNumber: 3,
  role: "avatar",
  placement: {},
  assetTitle: "Current art",
};
const detail = getArtworkAssignment as jest.Mock;
const current = getCurrentArtworkAssignment as jest.Mock;
const mutate = changeArtworkAssignment as jest.Mock;
const refresh = jest.fn();

beforeEach(() => {
  jest.resetAllMocks();
  detail.mockResolvedValue(assignment);
  current.mockResolvedValue(pin);
  mutate.mockResolvedValue({ assignmentId: 9, revision: "12" });
  refresh.mockResolvedValue(undefined);
});

function mount(item = assignment, v = version, a = asset) {
  return render(
    <ArtworkAssignmentActions items={[item]} asset={a} version={v} refresh={refresh} />,
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
async function review(action: string) {
  click(`Review ${action} for assignment #9`);
  await screen.findByRole("button", { name: `Confirm ${action}` });
}

test("rollback compares cross-asset pins and submits the authoritative ID once", async () => {
  mount();
  await review("rollback");
  expect(screen.getByText(/Avatar AV-01 · Role avatar/)).toBeInTheDocument();
  expect(screen.getByText(/Current art · Version 3/)).toBeInTheDocument();
  expect(screen.getByText(/Historical art · Version 2/)).toBeInTheDocument();
  expect(screen.getByText(/retires the current pin/)).toBeInTheDocument();
  expect(current).toHaveBeenCalledWith({ type: "avatar", id: "AV-01" }, "avatar");
  expect(mutate).not.toHaveBeenCalled();
  detail.mockResolvedValueOnce({ ...assignment, status: "published" });
  click("Confirm rollback");
  await screen.findByText(/Assignment #9 is now published/);
  expect(mutate).toHaveBeenCalledWith(9, "rollback", 42);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("withdrawal requires the published pin and explicit confirmation", async () => {
  const published = { ...assignment, status: "published" };
  detail.mockResolvedValue(published);
  current.mockResolvedValue({ ...pin, id: 9, assetId: 3, versionId: 8 });
  mount(published);
  await review("withdraw");
  expect(screen.getByText(/saved avatar selections are preserved/)).toBeInTheDocument();
  detail.mockResolvedValueOnce(assignment);
  current.mockResolvedValueOnce(null);
  click("Confirm withdraw");
  await screen.findByText(/Assignment #9 is now retired/);
  expect(mutate).toHaveBeenCalledWith(9, "withdraw", undefined);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("a stale published assignment cannot be withdrawn", async () => {
  const published = { ...assignment, status: "published" };
  detail.mockResolvedValue(published);
  mount(published);
  click("Review withdraw for assignment #9");
  await screen.findByText(/no longer available/);
  expect(screen.queryByRole("button", { name: "Confirm withdraw" })).not.toBeInTheDocument();
  expect(mutate).not.toHaveBeenCalled();
});

test("empty current slot is explicit and rollback sends null", async () => {
  current.mockResolvedValue(null);
  mount();
  await review("rollback");
  expect(screen.getByText(/server confirmed there is no current/)).toBeInTheDocument();
  detail.mockResolvedValueOnce({ ...assignment, status: "published" });
  click("Confirm rollback");
  await screen.findByText(/Assignment #9 is now published/);
  expect(mutate).toHaveBeenCalledWith(9, "rollback", null);
});

test("409 requires refreshed comparison and renewed confirmation", async () => {
  mutate.mockRejectedValueOnce(new ApiError(409, "conflict"));
  current
    .mockResolvedValueOnce(pin)
    .mockResolvedValueOnce({ ...pin, id: 55, assetTitle: "New pin" });
  mount();
  await review("rollback");
  click("Confirm rollback");
  await screen.findByText(/New pin · Version 3/);
  expect(screen.queryByRole("button", { name: "Confirm rollback" })).not.toBeInTheDocument();
  click("Review updated rollback");
  expect(mutate).toHaveBeenCalledTimes(1);
  detail.mockResolvedValueOnce({ ...assignment, status: "published" });
  click("Confirm rollback");
  await screen.findByText(/Assignment #9 is now published/);
  expect(mutate).toHaveBeenLastCalledWith(9, "rollback", 55);
});

test("integrity failure is surfaced and never retried automatically", async () => {
  mutate.mockRejectedValueOnce(new ApiError(422, "integrity"));
  mount();
  await review("rollback");
  click("Confirm rollback");
  await screen.findByText(/integrity verification/);
  expect(screen.queryByRole("button", { name: "Confirm rollback" })).not.toBeInTheDocument();
  expect(mutate).toHaveBeenCalledTimes(1);
});

test("timeout inspects authoritative state and failed inspection stays locked", async () => {
  mutate.mockRejectedValueOnce(new Error("timeout"));
  mount();
  await review("rollback");
  current.mockRejectedValueOnce(new Error("offline"));
  click("Confirm rollback");
  await screen.findByText(/Could not verify current state/);
  expect(screen.queryByRole("button", { name: "Close review" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Confirm rollback" })).not.toBeInTheDocument();
  detail.mockResolvedValueOnce({ ...assignment, status: "published" });
  click("Inspect state");
  await screen.findByText(/Assignment #9 is now published/);
  expect(mutate).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("failed initial lookup disables confirmation and ineligible versions cannot roll back", async () => {
  current.mockRejectedValueOnce(new Error("offline"));
  const view = mount();
  click("Review rollback for assignment #9");
  await screen.findByText(/Confirmation is disabled/);
  expect(screen.queryByRole("button", { name: "Confirm rollback" })).not.toBeInTheDocument();
  expect(mutate).not.toHaveBeenCalled();
  view.unmount();
  mount(assignment, { ...version, status: "retired" });
  expect(screen.queryByRole("button", { name: /Review rollback/ })).not.toBeInTheDocument();
});

test("failed refresh after mutation keeps inspection locked", async () => {
  mount();
  await review("rollback");
  detail.mockResolvedValue({ ...assignment, status: "published" });
  refresh.mockRejectedValueOnce(new Error("offline"));
  click("Confirm rollback");
  await screen.findByText(/Could not verify current state/);
  expect(screen.queryByRole("button", { name: "Close review" })).not.toBeInTheDocument();
  click("Inspect state");
  await screen.findByText(/Assignment #9 is now published/);
  expect(mutate).toHaveBeenCalledTimes(1);
});
