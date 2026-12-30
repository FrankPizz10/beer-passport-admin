import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ArtworkPublication } from "./ArtworkPublication";
import {
  getArtworkAssignment,
  getCurrentArtworkAssignment,
  publishArtworkAssignment,
} from "../api/artwork";
import { ApiError } from "../api/client";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({
  getArtworkAssignment: jest.fn(),
  getCurrentArtworkAssignment: jest.fn(),
  publishArtworkAssignment: jest.fn(),
}));

const asset = { id: 3, title: "Proposed art", role: "scene", status: "approved" } as any;
const version = { id: 8, version_number: 2, status: "approved" } as any;
const draft = {
  id: 9,
  asset_id: 3,
  version_id: 8,
  role: "scene",
  status: "draft",
  beer_id: 12,
  style_id: null,
  category_id: null,
  brewery_id: null,
  collection_id: null,
  avatar_id: null,
  global_slot: null,
  placement: { scrim: "surface" },
  exception_reason: null,
  events: [],
};
const current = {
  id: 42,
  assetId: 7,
  versionId: 10,
  versionNumber: 3,
  role: "scene",
  placement: { matte: "day_card" },
  assetTitle: "Other art",
};
const refresh = jest.fn();
const detailMock = getArtworkAssignment as jest.Mock;
const currentMock = getCurrentArtworkAssignment as jest.Mock;
const publishMock = publishArtworkAssignment as jest.Mock;

beforeEach(() => {
  jest.resetAllMocks();
  detailMock.mockResolvedValue(draft);
  currentMock.mockResolvedValue(current);
  refresh.mockResolvedValue(undefined);
  publishMock.mockResolvedValue({ assignmentId: 9, revision: "12" });
});

function mount() {
  return render(
    <ArtworkPublication items={[draft]} asset={asset} version={version} refresh={refresh} />,
  );
}
async function open() {
  fireEvent.click(screen.getByRole("button", { name: /Review publication for assignment/ }));
}
async function confirm() {
  fireEvent.click(await screen.findByRole("button", { name: "Confirm publication" }));
}

test("shows both pins and explicitly replaces a different asset", async () => {
  mount();
  await open();
  expect(await screen.findByText(/Other art · Version 3/)).toBeInTheDocument();
  expect(screen.getByText(/Proposed art · Version 2/)).toBeInTheDocument();
  expect(screen.getByText(/Beer 12 · Role scene/)).toBeInTheDocument();
  expect(screen.getByText(/day_card/)).toBeInTheDocument();
  expect(screen.getByText(/surface/)).toBeInTheDocument();
  expect(currentMock).toHaveBeenCalledWith({ type: "beer", id: 12 }, "scene");
  expect(publishMock).not.toHaveBeenCalled();
  detailMock.mockResolvedValueOnce({
    ...draft,
    status: "published",
    events: [{ event: "published" }],
  });
  await confirm();
  await screen.findByText(/Assignment #9 is now published/);
  expect(publishMock).toHaveBeenCalledWith(9, 42);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("publishes into a confirmed empty slot", async () => {
  currentMock.mockResolvedValue(null);
  mount();
  await open();
  await screen.findByText(/server confirmed there is no current published pin/);
  detailMock.mockResolvedValueOnce({ ...draft, status: "published" });
  await confirm();
  await screen.findByText(/Assignment #9 is now published/);
  expect(publishMock).toHaveBeenCalledWith(9, null);
});

test("failed lookup disables confirmation and never publishes", async () => {
  currentMock.mockRejectedValue(new Error("unavailable"));
  mount();
  await open();
  await screen.findByText(/Publication is disabled/);
  expect(screen.queryByRole("button", { name: "Confirm publication" })).not.toBeInTheDocument();
  expect(publishMock).not.toHaveBeenCalled();
});

test("409 reloads the pin and requires renewed review and confirmation", async () => {
  publishMock.mockRejectedValueOnce(new ApiError(409, "conflict"));
  currentMock
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce({ ...current, id: 55, assetTitle: "New art" });
  mount();
  await open();
  await confirm();
  await screen.findByText(/New art · Version 3/);
  expect(screen.queryByRole("button", { name: "Confirm publication" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Review updated publication" }));
  expect(publishMock).toHaveBeenCalledTimes(1);
  detailMock.mockResolvedValueOnce({ ...draft, status: "published" });
  await confirm();
  await screen.findByText(/Assignment #9 is now published/);
  expect(publishMock).toHaveBeenLastCalledWith(9, 55);
});

test("uncertain publication inspects state without retrying a completed request", async () => {
  publishMock.mockRejectedValueOnce(new Error("timeout"));
  mount();
  await open();
  await screen.findByRole("button", { name: "Confirm publication" });
  detailMock.mockResolvedValueOnce({ ...draft, status: "published" });
  await confirm();
  await screen.findByText(/Assignment #9 is now published/);
  expect(publishMock).toHaveBeenCalledTimes(1);
  expect(currentMock).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("failed inspection after timeout remains locked until state is verified", async () => {
  publishMock.mockRejectedValueOnce(new Error("timeout"));
  mount();
  await open();
  await screen.findByRole("button", { name: "Confirm publication" });
  currentMock.mockRejectedValueOnce(new Error("offline"));
  await confirm();
  await screen.findByText(/Inspect state before continuing/);
  expect(screen.queryByRole("button", { name: "Close review" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Confirm publication" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Inspect state" }));
  await screen.findByRole("button", { name: "Review updated publication" });
  expect(publishMock).toHaveBeenCalledTimes(1);
});

test("unapproved versions cannot start publication", () => {
  render(
    <ArtworkPublication
      items={[draft]}
      asset={asset}
      version={{ ...version, status: "draft" }}
      refresh={refresh}
    />,
  );
  expect(screen.getByRole("button", { name: /Review publication/ })).toBeDisabled();
  expect(detailMock).not.toHaveBeenCalled();
});

test("invalid target on the authoritative draft cannot be reviewed", async () => {
  detailMock.mockResolvedValue({ ...draft, style_id: 4 });
  mount();
  await open();
  await screen.findByText(/Publication is disabled/);
  expect(currentMock).not.toHaveBeenCalled();
  expect(publishMock).not.toHaveBeenCalled();
});
