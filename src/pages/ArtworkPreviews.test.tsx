import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { onAuthStateChanged } from "firebase/auth";
import { auth } from "../Firebase/firebase";
import { ArtworkVersionDetail, getArtworkPreview } from "../api/artwork";
import { ApiError } from "../api/client";
import { ArtworkPreviews } from "./ArtworkPreviews";

jest.mock("firebase/auth", () => ({ onAuthStateChanged: jest.fn() }));
jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("../api/artwork", () => ({ getArtworkPreview: jest.fn() }));

const derivative = {
  id: 7,
  slot_class: "avatar.circle",
  width: 128,
  height: 128,
  format: "png",
  byte_size: 40,
  sha256: "a".repeat(64),
};
const version = {
  id: 8,
  asset_id: 3,
  asset: { role: "avatar" },
  variants: [
    { id: 1, variant: "day", derivatives: [derivative] },
    { id: 2, variant: "night", derivatives: [{ ...derivative, id: 9 }] },
    { id: 3, variant: "transparent", derivatives: [{ ...derivative, id: 10, slot_class: "icon" }] },
  ],
} as ArtworkVersionDetail;
let authListener: (user: unknown) => void;
const revoke = jest.fn();
const create = jest.fn();
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  jest.resetAllMocks();
  Object.assign(auth, { currentUser: { uid: "admin" } });
  (onAuthStateChanged as jest.Mock).mockImplementation((_auth, callback) => {
    authListener = callback;
    return jest.fn();
  });
  let count = 0;
  create.mockImplementation(() => `blob:preview-${++count}`);
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
  (getArtworkPreview as jest.Mock).mockResolvedValue({
    blob: new Blob(["png"]),
    expiresAt: Date.now() + 120000,
  });
});

afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  jest.useRealTimers();
});

function renderPreview(detail = version) {
  return render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes>
        <Route
          path="/"
          element={
            <>
              <ArtworkPreviews version={detail} />
              <Link to="/away">Leave</Link>
            </>
          }
        />
        <Route path="/away" element={<p>Other page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

test("compares fitted circular Day/Night previews and changes transparency backgrounds", async () => {
  renderPreview();
  expect(getArtworkPreview).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Compare Day/Night" }));
  const day = await screen.findByRole("img", { name: "day avatar.circle derivative" });
  expect(day).toHaveClass("artwork-preview-fitted-avatar");
  expect(
    await screen.findByRole("img", { name: "night avatar.circle derivative" }),
  ).toBeInTheDocument();
  expect(getArtworkPreview).toHaveBeenCalledTimes(2);
  fireEvent.change(screen.getByLabelText("Preview background"), { target: { value: "dark" } });
  expect(screen.getByLabelText("Preview background")).toHaveValue("dark");
  expect(getArtworkPreview).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Day/Night comparison unavailable for this size.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Close previews" }));
  expect(revoke).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Preview transparent" }));
  expect(
    await screen.findByRole("img", { name: "transparent icon derivative" }),
  ).toBeInTheDocument();
});

test.each([
  [401, "Sign in again"],
  [403, "do not have access"],
  [503, "unavailable or expired"],
])("handles status %s and refreshes through a new request", async (status, message) => {
  (getArtworkPreview as jest.Mock).mockRejectedValueOnce(new ApiError(status as number, "failure"));
  renderPreview();
  fireEvent.click(screen.getAllByRole("button", { name: "Preview day" })[0]);
  expect(await screen.findByRole("alert")).toHaveTextContent(message as string);
  fireEvent.click(screen.getByRole("button", { name: "Refresh preview" }));
  expect(
    await screen.findByRole("img", { name: "day avatar.circle derivative" }),
  ).toBeInTheDocument();
  expect(getArtworkPreview).toHaveBeenCalledTimes(2);
});

test("clears expired previews and obtains a fresh preview on refresh", async () => {
  jest.useFakeTimers();
  (getArtworkPreview as jest.Mock).mockResolvedValueOnce({
    blob: new Blob(["png"]),
    expiresAt: Date.now() + 1000,
  });
  renderPreview();
  fireEvent.click(screen.getByRole("button", { name: "Compare Day/Night" }));
  expect(
    await screen.findByRole("img", { name: "day avatar.circle derivative" }),
  ).toBeInTheDocument();
  act(() => {
    jest.advanceTimersByTime(1000);
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Preview expired");
  expect(revoke).toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "Refresh preview" })[0]);
  expect(
    await screen.findByRole("img", { name: "day avatar.circle derivative" }),
  ).toBeInTheDocument();
  expect(getArtworkPreview).toHaveBeenCalledTimes(3);
});

test("logout clears previews and ignores in-flight results", async () => {
  let resolve!: (value: unknown) => void;
  (getArtworkPreview as jest.Mock).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderPreview();
  fireEvent.click(screen.getByRole("button", { name: "Compare Day/Night" }));
  expect(
    await screen.findByRole("img", { name: "night avatar.circle derivative" }),
  ).toBeInTheDocument();
  act(() => {
    Object.assign(auth, { currentUser: null });
    authListener(null);
  });
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
  expect(revoke).toHaveBeenCalled();
  await act(async () => {
    resolve({ blob: new Blob(), expiresAt: Date.now() + 1000 });
  });
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});

test("navigation revokes previews and missing derivatives have no controls", async () => {
  renderPreview();
  fireEvent.click(screen.getByRole("button", { name: "Compare Day/Night" }));
  await screen.findByRole("img", { name: "day avatar.circle derivative" });
  fireEvent.click(screen.getByRole("link", { name: "Leave" }));
  expect(revoke).toHaveBeenCalled();
  renderPreview({ ...version, variants: [] });
  expect(screen.getByText("No derivatives available for preview.")).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /Preview day/ })).not.toBeInTheDocument(),
  );
});
