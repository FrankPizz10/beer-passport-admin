import React from "react";
// Pin action button placement to the container whose styles caused the regression.
/* eslint-disable testing-library/no-node-access */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import BeerDetailPage from "./BeerDetailPage";
import { apiGet, apiPost } from "../api/client";

jest.mock("../api/client", () => ({
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

const mockApiGet = apiGet as jest.Mock;
const mockApiPost = apiPost as jest.Mock;

// A beverage whose approved image lives in private storage: the detail
// payload reports kind "product" with image_url null.
const privateBeerDetail = {
  id: 7,
  name: "Secret Stout",
  abv: 6.4,
  ibu: 35,
  srm: 30,
  upc: null,
  descript: "A stout.",
  discontinued: false,
  last_mod: "2026-01-01T00:00:00.000Z",
  brewery: { id: 1, name: "Brewery One" },
  style: { id: 2, name: "Stout" },
  category: { id: 3, name: "Ale" },
  image_url: null,
  image_kind: "product",
  image_provenance: {
    tier: "A",
    source_type: "test",
    license_type: "CC0",
    attribution: "",
    license_url: "",
    status: "approved",
  },
  collections: [],
  user_beers_count: 3,
  liked_count: 1,
  counts: { user_beers: 3, liked_user_beers: 1 },
};

const renderDetail = () =>
  render(
    <MemoryRouter initialEntries={["/admin/catalog/beers/7"]}>
      <Routes>
        <Route path="/admin/catalog/beers/:id" element={<BeerDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(() => {
  jest.clearAllMocks();
});

test("renders the presigned image when the images endpoint returns a URL", async () => {
  mockApiGet.mockImplementation((path: string) => {
    if (path === "/catalog/beers/7") return Promise.resolve(privateBeerDetail);
    if (path === "/images/7")
      return Promise.resolve({
        url: "https://signed.example.com/presigned-object",
        expires_at: "2026-01-01T00:15:00.000Z",
      });
    return Promise.reject(new Error(`unexpected path ${path}`));
  });
  renderDetail();
  const img = await screen.findByAltText("Secret Stout");
  expect(img).toHaveAttribute("src", "https://signed.example.com/presigned-object");
  expect(mockApiGet).toHaveBeenCalledWith("/images/7");
});

test("Save changes is present, enabled, and posts a routine edit (invisible-button regression)", async () => {
  // The live defect: the editor's primary button inside
  // .decision-actions rendered as an unlabeled blank box because the
  // container rule `.decision-actions button { background: #fff }`
  // beat the lone `.btn-primary` rule while its white text applied.
  // The CSS contract is pinned in viewerCss.test.ts; this pins the
  // DOM side and the save flow itself.
  mockApiPost.mockResolvedValue({ status: "applied", id: 1 });
  mockApiGet.mockImplementation((path: string) => {
    if (path === "/catalog/beers/7") return Promise.resolve(privateBeerDetail);
    if (path === "/images/7")
      return Promise.resolve({
        url: "https://signed.example.com/x",
        expires_at: "2026-01-01T00:15:00.000Z",
      });
    if (path === "/catalog/change-options/beers/7")
      return Promise.resolve({
        entity: "beers",
        id: 7,
        fields: {
          name: { type: "text", max: 255 },
          descript: { type: "text", routine: true },
        },
        current: { name: "Secret Stout", descript: "A stout.", archived_at: null },
        version: "fixture-v1",
        writes_enabled: true,
        archive_enabled: false,
      });
    return Promise.reject(new Error(`unexpected path ${path}`));
  });
  renderDetail();
  const saveButton = await screen.findByRole("button", { name: "Save changes" });
  expect(saveButton).toHaveClass("btn");
  expect(saveButton).toHaveClass("btn-primary");
  expect(saveButton.closest(".decision-actions")).not.toBeNull();
  expect(saveButton).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Description"), {
    target: { value: "A very secret stout." },
  });
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: "Fix description typo" },
  });
  fireEvent.click(saveButton);
  await waitFor(() =>
    expect(mockApiPost).toHaveBeenCalledWith("/catalog/change-options/beers/7/requests", {
      action: "edit",
      version: "fixture-v1",
      changes: { descript: "A very secret stout." },
      reason: "Fix description typo",
    }),
  );
  // After the save the page reloads its data and the editor comes
  // back enabled with the same primary button (the editor's transient
  // "Change saved" message does not survive the page-level reload:
  // BeerDetailPage swaps to its Loading state, unmounting the
  // editor - pre-existing behavior, noted in PR_NOTES_FIXES.md).
  await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled());
});

test("falls back to initials when the images endpoint fails", async () => {
  mockApiGet.mockImplementation((path: string) => {
    if (path === "/catalog/beers/7") return Promise.resolve(privateBeerDetail);
    return Promise.reject(new Error("no signed url"));
  });
  renderDetail();
  expect(await screen.findByText("No approved image exists for this beer.")).toBeInTheDocument();
  expect(screen.getByText("SS")).toBeInTheDocument();
  expect(screen.queryByAltText("Secret Stout")).not.toBeInTheDocument();
});
