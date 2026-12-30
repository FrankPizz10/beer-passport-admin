import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { ArtworkIngestionPage } from "./ArtworkIngestionPage";
import { getArtworkPolicy, ingestArtwork, registerArtworkPolicy } from "../api/artwork";
import { findPolicyVersions, parseInventory, prepareArtwork } from "../api/artworkPackage";

jest.mock("../api/artwork", () => ({
  getArtworkPolicy: jest.fn(),
  ingestArtwork: jest.fn(),
  registerArtworkPolicy: jest.fn(),
}));
jest.mock("../api/artworkPackage", () => ({
  policyThemes: () => ["day", "night"],
  findPolicyVersions: jest.fn(),
  parseInventory: jest.fn(),
  prepareArtwork: jest.fn(),
}));
const policy = {
  id: 4,
  sha256: "a".repeat(64),
  document: {
    artwork: {
      identity: "UI-01",
      title: "Icon",
      role: "icon",
      provenance: { kind: "owner_confirmed", sourceId: "owner" },
      variants: { day: { slot: "icon", sha256: "a" }, night: { slot: "icon", sha256: "b" } },
    },
    slots: { icon: { width: 10, height: 10 } },
  },
};

function renderPage(role: string) {
  return render(
    <MemoryRouter initialEntries={["/ingest"]}>
      <Routes>
        <Route element={<Outlet context={{ role }} />}>
          <Route path="/ingest" element={<ArtworkIngestionPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}
beforeEach(() => {
  jest.resetAllMocks();
  (getArtworkPolicy as jest.Mock).mockResolvedValue(policy);
  (registerArtworkPolicy as jest.Mock).mockResolvedValue({ id: 4, sha256: policy.sha256 });
  (findPolicyVersions as jest.Mock).mockResolvedValue([]);
  (parseInventory as jest.Mock).mockReturnValue([]);
  (prepareArtwork as jest.Mock).mockResolvedValue({ day: {}, night: {} });
});

async function selectPackage() {
  fireEvent.change(screen.getByLabelText("Registered policy ID"), { target: { value: "4" } });
  fireEvent.click(screen.getByText("Inspect policy"));
  await screen.findByText("Policy #4");
  const manifest = new File(["{}"], "manifest.json");
  Object.defineProperty(manifest, "text", { value: async () => "{}" });
  fireEvent.change(screen.getByLabelText("Inventory v1 manifest"), {
    target: { files: [manifest] },
  });
  await screen.findByText("Inventory loaded.");
  fireEvent.change(screen.getByLabelText(/Day master/), {
    target: { files: [new File(["x"], "day.png")] },
  });
  fireEvent.change(screen.getByLabelText(/Night master/), {
    target: { files: [new File(["x"], "night.png")] },
  });
}

test("granted admins cannot access mutation controls or call APIs", () => {
  renderPage("admin");
  expect(screen.getByText("Owner access is required.")).toBeInTheDocument();
  expect(screen.queryByText("Register digest")).not.toBeInTheDocument();
  expect(registerArtworkPolicy).not.toHaveBeenCalled();
  expect(ingestArtwork).not.toHaveBeenCalled();
});

test("registers only a digest and displays owner-confirmed provenance", async () => {
  renderPage("owner");
  fireEvent.change(screen.getByLabelText("Reviewed document SHA-256"), {
    target: { value: "invalid" },
  });
  fireEvent.click(screen.getByText("Register digest"));
  expect(screen.getByRole("alert")).toHaveTextContent(/SHA-256/);
  expect(registerArtworkPolicy).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Reviewed document SHA-256"), {
    target: { value: policy.sha256 },
  });
  fireEvent.click(screen.getByText("Register digest"));
  await screen.findByText("Policy #4");
  expect(registerArtworkPolicy).toHaveBeenCalledWith(policy.sha256);
  expect(getArtworkPolicy).toHaveBeenCalledWith(4);
  expect(screen.getByText(/Owner-confirmed/)).toBeInTheDocument();
});

test("shows reused result links without lifecycle controls", async () => {
  (ingestArtwork as jest.Mock).mockResolvedValue({ assetId: 8, versionId: 9, reused: true });
  renderPage("owner");
  await selectPackage();
  fireEvent.click(screen.getByText("Submit artwork"));
  expect(await screen.findByText("Existing version reused.")).toBeInTheDocument();
  expect(screen.getByText("Inspect version #9")).toHaveAttribute(
    "href",
    "/admin/artwork/versions/9",
  );
  expect(ingestArtwork).toHaveBeenCalledTimes(1);
});

test("ambiguous failure locks submission until library check and explicit retry", async () => {
  (ingestArtwork as jest.Mock).mockRejectedValue(new Error("Network error"));
  renderPage("owner");
  await selectPackage();
  fireEvent.click(screen.getByText("Submit artwork"));
  await screen.findByText(/outcome may be uncertain/);
  expect(screen.getByText("Submit artwork")).toBeDisabled();
  (findPolicyVersions as jest.Mock).mockRejectedValueOnce(new Error("unavailable"));
  fireEvent.click(screen.getByText("Check library state"));
  await screen.findByText(/could not be verified/);
  expect(screen.queryByText("Enable manual retry")).not.toBeInTheDocument();
  (findPolicyVersions as jest.Mock).mockResolvedValueOnce([{ assetId: 8, versionId: 9 }]);
  fireEvent.click(screen.getByText("Check library state"));
  await screen.findByText("Version #9");
  expect(ingestArtwork).toHaveBeenCalledTimes(1);
});

test("allows manual retry after a successful empty library check", async () => {
  (ingestArtwork as jest.Mock).mockRejectedValue(new Error("Busy"));
  renderPage("owner");
  await selectPackage();
  fireEvent.click(screen.getByText("Submit artwork"));
  await screen.findByText(/outcome may be uncertain/);
  fireEvent.click(screen.getByText("Check library state"));
  fireEvent.click(await screen.findByText("Enable manual retry"));
  expect(screen.getByText("Submit artwork")).toBeEnabled();
  expect(ingestArtwork).toHaveBeenCalledTimes(1);
});

test("preflight prevents submission when a matching version exists", async () => {
  (findPolicyVersions as jest.Mock).mockResolvedValue([{ assetId: 8, versionId: 9 }]);
  renderPage("owner");
  await selectPackage();
  fireEvent.click(screen.getByText("Submit artwork"));
  await screen.findByText("Version #9");
  expect(ingestArtwork).not.toHaveBeenCalled();
});
