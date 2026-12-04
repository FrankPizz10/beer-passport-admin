import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import SignInPage from "./SignInPage";
import {
  GoogleAuthProvider,
  OAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
} from "firebase/auth";
import { apiGet } from "../api/client";

jest.mock("../api/client", () => ({ apiGet: jest.fn() }));

jest.mock("firebase/auth", () => ({
  GoogleAuthProvider: class GoogleProvider { providerId = "google.com"; },
  OAuthProvider: class AppleProvider {
    providerId: string;
    scopes: string[] = [];
    constructor(providerId: string) { this.providerId = providerId; }
    addScope(scope: string) { this.scopes.push(scope); }
  },
  signInWithPopup: jest.fn(),
  signInWithEmailAndPassword: jest.fn(),
  onAuthStateChanged: jest.fn(),
}));

jest.mock("../Firebase/firebase", () => ({ auth: {}, db: {}, functions: {} }));

const mockOnAuth = onAuthStateChanged as jest.Mock;
const mockSignIn = signInWithEmailAndPassword as jest.Mock;
const mockPopupSignIn = signInWithPopup as jest.Mock;
let authObserver: ((user: unknown) => void) | undefined;

function renderPage() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<SignInPage />} />
        <Route path="/admin" element={<div>Admin Home</div>} />
      </Routes>
    </MemoryRouter>
  );
}

function signedInUser() {
  return { uid: "firebase-uid", email: "admin@example.com" };
}

beforeEach(() => {
  jest.clearAllMocks();
  authObserver = undefined;
  (apiGet as jest.Mock).mockResolvedValue({ role: "owner" });
  mockOnAuth.mockImplementation((_auth: unknown, cb: (u: unknown) => void) => {
    authObserver = cb;
    cb(null);
    return jest.fn();
  });
  mockSignIn.mockImplementation(async (...args: unknown[]) => {
    authObserver?.(signedInUser());
    return { user: signedInUser(), args };
  });
  mockPopupSignIn.mockImplementation(async (...args: unknown[]) => {
    authObserver?.(signedInUser());
    return { user: signedInUser(), args };
  });
});
test("initial signed-out state is quiet and identifies the field as email", () => {
  renderPage();
  expect(screen.getByLabelText("Email:")).toHaveAttribute("type", "email");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText("User is not signed in")).not.toBeInTheDocument();
});

test("owner-authorized Google sign-in checks the API session before navigation", async () => {
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(await screen.findByText("Admin Home")).toBeInTheDocument();
  expect(mockPopupSignIn).toHaveBeenCalledWith({}, expect.any(GoogleAuthProvider));
  expect(apiGet).toHaveBeenCalledWith("/admin/session");
});

test("Apple sign-in uses Firebase's Apple web provider", async () => {
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Continue with Apple" }));
  expect(await screen.findByText("Admin Home")).toBeInTheDocument();
  expect(mockPopupSignIn).toHaveBeenCalledWith({}, expect.any(OAuthProvider));
  expect(mockPopupSignIn.mock.calls[0][1]).toMatchObject({ providerId: "apple.com", scopes: ["email", "name"] });
});

test("signed-in account without an admin grant is denied", async () => {
  (apiGet as jest.Mock).mockRejectedValue({ status: 403, message: "sensitive server detail" });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This account does not have admin access. Contact the admin owner."
  );
  expect(screen.queryByText("Admin Home")).not.toBeInTheDocument();
  expect(screen.queryByText(/sensitive server detail/)).not.toBeInTheDocument();
});

test("provider cancellation is recoverable and not shown as an error", async () => {
  mockPopupSignIn.mockRejectedValue({ code: "auth/popup-closed-by-user", message: "raw provider error" });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Continue with Google" }));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent("Sign-in was canceled. You can try again.")
  );
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByText(/raw provider error/)).not.toBeInTheDocument();
});

test("provider failure displays a safe message without logging raw Firebase errors", async () => {
  const log = jest.spyOn(console, "log").mockImplementation(() => {});
  mockPopupSignIn.mockRejectedValue({ code: "auth/operation-not-allowed", message: "raw provider detail" });
  renderPage();
  fireEvent.click(screen.getByRole("button", { name: "Continue with Apple" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in couldn't be completed.");
  expect(screen.queryByText(/raw provider detail/)).not.toBeInTheDocument();
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});

test("email and password sign-in remains available and reaches the same server check", async () => {
  renderPage();
  fireEvent.change(screen.getByLabelText("Email:"), { target: { value: "admin@example.com" } });
  fireEvent.change(screen.getByLabelText("Password:"), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
  expect(await screen.findByText("Admin Home")).toBeInTheDocument();
  expect(mockSignIn).toHaveBeenCalledWith({}, "admin@example.com", "secret");
  expect(apiGet).toHaveBeenCalledWith("/admin/session");
});

test("email login errors are generic and do not expose Firebase text", async () => {
  mockSignIn.mockRejectedValue({ code: "auth/invalid-credential", message: "raw Firebase detail" });
  renderPage();
  fireEvent.change(screen.getByLabelText("Email:"), { target: { value: "admin@example.com" } });
  fireEvent.change(screen.getByLabelText("Password:"), { target: { value: "wrong" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Email or password is incorrect."));
  expect(screen.queryByText(/raw Firebase detail/)).not.toBeInTheDocument();
});
