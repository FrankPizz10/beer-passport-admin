import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GoogleAuthProvider, linkWithPopup } from "firebase/auth";
import AdminAccountsPage from "./AdminAccountsPage";
import { apiGet, apiPost } from "../api/client";
import { auth } from "../Firebase/firebase";

jest.mock("../api/client", () => ({ apiGet: jest.fn(), apiPost: jest.fn() }));
jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
jest.mock("firebase/auth", () => ({
  GoogleAuthProvider: class GoogleProvider {
    static PROVIDER_ID = "google.com";
    setCustomParameters = jest.fn();
  },
  linkWithPopup: jest.fn(),
}));

const mockLink = linkWithPopup as jest.Mock;
const makeOwner = () => ({ uid: "owner", providerData: [{ providerId: "password" }] });
const accounts = {
  owner: { uid: "owner", email: "owner@example.com", user_name: "Owner" },
  writes_enabled: true,
  results: [
    {
      uid: "reviewer",
      email: "reviewer@example.com",
      user_name: "Reviewer",
      granted_at: "2026-11-25T00:00:00Z",
    },
  ],
};
beforeEach(() => {
  jest.resetAllMocks();
  (apiGet as jest.Mock).mockImplementation((path: string) =>
    Promise.resolve(path === "/admin/accounts" ? accounts : { results: [] }),
  );
  (apiPost as jest.Mock).mockResolvedValue({});
  Object.assign(auth, { currentUser: makeOwner() });
  jest.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => jest.restoreAllMocks());

test("grants an existing account only after confirming the email", async () => {
  render(<AdminAccountsPage />);
  await screen.findByText(/owner@example.com/);
  fireEvent.change(screen.getByLabelText("Account email"), {
    target: { value: "new@example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Grant admin access" }));
  expect(await screen.findByText("Admin access granted.")).toBeInTheDocument();
  await waitFor(() =>
    expect(apiPost).toHaveBeenCalledWith("/admin/accounts", { email: "new@example.com" }),
  );
});

test("does not revoke when confirmation is canceled", async () => {
  (window.confirm as jest.Mock).mockReturnValue(false);
  render(<AdminAccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Revoke" }));
  expect(apiPost).not.toHaveBeenCalled();
});

test("reports when the owner write connection is disabled", async () => {
  (apiGet as jest.Mock).mockImplementation((path: string) =>
    Promise.resolve(
      path === "/admin/accounts" ? { ...accounts, writes_enabled: false } : { results: [] },
    ),
  );
  render(<AdminAccountsPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("not configured");
  expect(screen.getByRole("button", { name: "Grant admin access" })).toBeDisabled();
});

test("links a Google identity through the chooser on the existing owner UID", async () => {
  const owner = auth.currentUser!;
  mockLink.mockImplementation(async () => {
    Object.assign(owner, { providerData: [...owner.providerData, { providerId: "google.com" }] });
    return { user: owner };
  });
  render(<AdminAccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Link Google account" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "Google is linked to the owner account.",
  );
  expect(mockLink).toHaveBeenCalledTimes(1);
  expect(mockLink).toHaveBeenCalledWith(owner, expect.any(GoogleAuthProvider));
  expect(mockLink.mock.calls[0][1].setCustomParameters).toHaveBeenCalledWith({
    prompt: "select_account",
  });
  expect(screen.queryByRole("button", { name: "Link Google account" })).not.toBeInTheDocument();
  expect(apiPost).not.toHaveBeenCalled();
});

test("shows linked status if Google is already on the owner record", async () => {
  const owner = makeOwner();
  owner.providerData.push({ providerId: "google.com" });
  Object.assign(auth, { currentUser: owner });
  render(<AdminAccountsPage />);
  expect(await screen.findByText("Google is linked to the owner account.")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Link Google account" })).not.toBeInTheDocument();
  expect(mockLink).not.toHaveBeenCalled();
});

test("rejects owner linking if the Firebase session UID differs, even with the same email", async () => {
  Object.assign(auth, {
    currentUser: { ...makeOwner(), uid: "other-user", email: accounts.owner.email },
  });
  render(<AdminAccountsPage />);
  await screen.findByText(/owner@example.com/);
  expect(screen.queryByRole("button", { name: "Link Google account" })).not.toBeInTheDocument();
  expect(mockLink).not.toHaveBeenCalled();
});

test("does not call Firebase if the session changes before linking", async () => {
  render(<AdminAccountsPage />);
  const link = await screen.findByRole("button", { name: "Link Google account" });
  Object.assign(auth, { currentUser: { ...makeOwner(), uid: "other-user" } });
  fireEvent.click(link);
  expect(mockLink).not.toHaveBeenCalled();
});

test("a caller denied by the owner API cannot link an account", async () => {
  (apiGet as jest.Mock).mockRejectedValue(new Error("Owner access required"));
  render(<AdminAccountsPage />);
  expect(await screen.findByText("Owner access required")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Link Google account" })).not.toBeInTheDocument();
  expect(mockLink).not.toHaveBeenCalled();
});

test("canceling the Google chooser leaves linking available", async () => {
  mockLink.mockRejectedValue({ code: "auth/popup-closed-by-user" });
  render(<AdminAccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Link Google account" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Google linking was canceled.");
  expect(screen.getByRole("button", { name: "Link Google account" })).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test.each([
  ["auth/credential-already-in-use", "already linked to another Firebase account"],
  ["auth/requires-recent-login", "Sign in again using your existing owner sign-in method"],
])("linking reports %s without changing admin access", async (code, message) => {
  mockLink.mockRejectedValue({ code, message: "raw provider detail" });
  render(<AdminAccountsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Link Google account" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(message);
  expect(alert).not.toHaveTextContent("raw provider detail");
  expect(apiPost).not.toHaveBeenCalled();
});
