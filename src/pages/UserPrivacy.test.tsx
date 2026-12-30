import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { apiGet } from "../api/client";
import UserDetailPage from "./UserDetailPage";
import UsersPage from "./UsersPage";

jest.mock("../api/client", () => ({ apiGet: jest.fn() }));
const get = apiGet as jest.Mock;
const basic = { id: 7, user_name: "alice", private: true, created_at: "2025-01-01" };

beforeEach(() => jest.resetAllMocks());

test("admin detail shows operational fields without requesting activity", async () => {
  get.mockResolvedValue({ ...basic, sensitive_access: false });
  render(
    <MemoryRouter initialEntries={["/users/7"]}>
      <Routes>
        <Route path="/users/:id" element={<UserDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByRole("heading", { name: "alice" })).toBeInTheDocument();
  expect(screen.getByText(/available to the owner only/)).toBeInTheDocument();
  expect(screen.queryByText("Email")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Friends" })).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(1);
});

test("owner can inspect identity and switch activity tabs", async () => {
  get.mockImplementation((path: string) =>
    Promise.resolve(
      path === "/users/7"
        ? {
            ...basic,
            sensitive_access: true,
            email: "alice@example.com",
            uid: "firebase-alice",
            age: 31,
            tried_count: 2,
            badge_count: 1,
          }
        : { results: [], pagination: { page: 1, total_pages: 0, total_results: 0 } },
    ),
  );
  render(
    <MemoryRouter initialEntries={["/users/7"]}>
      <Routes>
        <Route path="/users/:id" element={<UserDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText("alice@example.com")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Notifications" }));
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith("/users/7/notifications", expect.anything()),
  );
});

test("admin list omits sensitive columns", async () => {
  get.mockResolvedValue({
    results: [basic],
    sensitive_access: false,
    pagination: { page: 1, total_pages: 1, total_results: 1 },
  });
  render(
    <MemoryRouter>
      <UsersPage />
    </MemoryRouter>,
  );
  expect(await screen.findByRole("link", { name: "alice" })).toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Email" })).not.toBeInTheDocument();
  expect(screen.queryByRole("columnheader", { name: "Beers Tried" })).not.toBeInTheDocument();
});
