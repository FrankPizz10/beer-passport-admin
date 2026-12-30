import { auth } from "../Firebase/firebase";
import { createArtworkAssignment, getArtworkAssignment } from "./artwork";
import { globalRoles, supportsTarget, targetTypes, validTarget } from "./artworkAssignments";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));
const fetchMock = jest.fn();
const originalFetch = global.fetch;
const originalUrl = process.env.REACT_APP_SERVER_URL;

beforeEach(() => {
  process.env.REACT_APP_SERVER_URL = "https://server.example.test";
  Object.assign(auth, { currentUser: { getIdToken: async () => "test-token" } });
  global.fetch = fetchMock as typeof fetch;
  fetchMock.mockReset();
});
afterEach(() => {
  global.fetch = originalFetch;
  if (originalUrl === undefined) delete process.env.REACT_APP_SERVER_URL;
  else process.env.REACT_APP_SERVER_URL = originalUrl;
});

test("only server-supported role and target combinations are accepted", () => {
  expect(targetTypes.filter((type) => supportsTarget("glassware", type))).toEqual([
    "beer",
    "style",
    "category",
    "global",
  ]);
  expect(targetTypes.filter((type) => supportsTarget("avatar", type))).toEqual(["avatar"]);
  expect(supportsTarget("collection_stamp", "collection")).toBe(true);
  expect(supportsTarget("collection_stamp", "beer")).toBe(false);
  expect(validTarget("scene", { type: "brewery", id: 3 })).toBe(true);
  expect(validTarget("glassware", { type: "brewery", id: 3 })).toBe(false);
  expect(validTarget("avatar", { type: "avatar", id: "AV-13" })).toBe(true);
  expect(validTarget("avatar", { type: "avatar", id: "AV-14" })).toBe(false);
  expect(validTarget("scene", { type: "beer", id: 0 })).toBe(false);
  expect(validTarget("scene", { type: "beer", id: 1.5 })).toBe(false);
  Object.entries(globalRoles).forEach(([id, role]) => {
    expect(validTarget(role, { type: "global", id })).toBe(true);
  });
  expect(validTarget("scene", { type: "global", id: "invented" })).toBe(false);
});

test("creates a draft and reads its ordered events through canonical endpoints", async () => {
  const draft = { id: 9, status: "draft" };
  fetchMock.mockResolvedValue({ ok: true, json: async () => draft });
  await expect(
    createArtworkAssignment({
      assetId: 3,
      versionId: 8,
      target: { type: "beer", id: 12 },
      placement: { focal_point: { x: 0.2, y: 0.7 } },
      exceptionReason: "Reviewed crop",
    }),
  ).resolves.toEqual(draft);
  expect(fetchMock).toHaveBeenNthCalledWith(
    1,
    "https://server.example.test/admin/artwork/assignments",
    expect.objectContaining({
      method: "POST",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      body: JSON.stringify({
        assetId: 3,
        versionId: 8,
        target: { type: "beer", id: 12 },
        placement: { focal_point: { x: 0.2, y: 0.7 } },
        exceptionReason: "Reviewed crop",
      }),
      redirect: "error",
      cache: "no-store",
    }),
  );
  await getArtworkAssignment(9);
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    "https://server.example.test/admin/artwork/assignments/9",
    expect.objectContaining({ method: "GET" }),
  );
});

test.each([403, 409, 422, 503])("creation status %s is never retried", async (status) => {
  fetchMock.mockResolvedValue({ ok: false, status });
  await expect(
    createArtworkAssignment({ assetId: 3, versionId: 8, target: { type: "avatar", id: "AV-01" } }),
  ).rejects.toMatchObject({ status });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("missing identity and invalid IDs fail before a request", async () => {
  Object.assign(auth, { currentUser: null });
  await expect(getArtworkAssignment(9)).rejects.toMatchObject({ status: 401 });
  expect(() => getArtworkAssignment(0)).toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("current lookup encodes the exact typed slot and accepts only an explicit empty result", async () => {
  const { getCurrentArtworkAssignment } = await import("./artwork");
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ current: null }) });
  await expect(
    getCurrentArtworkAssignment({ type: "avatar", id: "AV-01" }, "avatar"),
  ).resolves.toBeNull();
  expect(fetchMock).toHaveBeenCalledWith(
    "https://server.example.test/admin/artwork/assignments/current?targetType=avatar&targetId=AV-01&role=avatar",
    expect.objectContaining({ method: "GET", cache: "no-store" }),
  );
  for (const response of [{}, { current: {} }, { current: false }]) {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => response });
    await expect(getCurrentArtworkAssignment({ type: "beer", id: 12 }, "scene")).rejects.toThrow();
  }
  fetchMock.mockResolvedValueOnce({ ok: false, status: 503 });
  await expect(
    getCurrentArtworkAssignment({ type: "beer", id: 12 }, "scene"),
  ).rejects.toMatchObject({ status: 503 });
});

test("current lookup preserves cross-asset metadata and publication sends the expected ID once", async () => {
  const { getCurrentArtworkAssignment, publishArtworkAssignment } = await import("./artwork");
  const pin = {
    id: 42,
    assetId: 7,
    versionId: 10,
    versionNumber: 3,
    role: "scene",
    placement: {},
    assetTitle: "Other art",
  };
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ current: pin }) });
  await expect(getCurrentArtworkAssignment({ type: "beer", id: 12 }, "scene")).resolves.toEqual(
    pin,
  );
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ assignmentId: 9, revision: "12" }),
  });
  await publishArtworkAssignment(9, 42);
  expect(fetchMock).toHaveBeenLastCalledWith(
    "https://server.example.test/admin/artwork/assignments/9/publish",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ expectedCurrentId: 42 }) }),
  );
  fetchMock.mockRejectedValueOnce(new Error("timeout"));
  await expect(publishArtworkAssignment(9, null)).rejects.toThrow();
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test("publication rejects unauthorized requests without retry", async () => {
  const { publishArtworkAssignment } = await import("./artwork");
  fetchMock.mockResolvedValue({ ok: false, status: 403 });
  await expect(publishArtworkAssignment(9, null)).rejects.toMatchObject({ status: 403 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("withdrawal and rollback send only canonical fields", async () => {
  const { changeArtworkAssignment } = await import("./artwork");
  fetchMock.mockResolvedValue({
    ok: true,
    json: async () => ({ assignmentId: 9, revision: "12" }),
  });
  await changeArtworkAssignment(9, "withdraw");
  await changeArtworkAssignment(9, "rollback", 42);
  await changeArtworkAssignment(9, "rollback", null);
  expect(fetchMock.mock.calls.map(([url, options]) => [url, options.body])).toEqual([
    ["https://server.example.test/admin/artwork/assignments/9/withdraw", "{}"],
    [
      "https://server.example.test/admin/artwork/assignments/9/rollback",
      '{"expectedCurrentId":42}',
    ],
    [
      "https://server.example.test/admin/artwork/assignments/9/rollback",
      '{"expectedCurrentId":null}',
    ],
  ]);
  await expect(changeArtworkAssignment(9, "rollback")).rejects.toThrow(/verified current/);
  await expect(changeArtworkAssignment(0, "withdraw")).rejects.toThrow(/Invalid artwork ID/);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

test.each([403, 409, 422, 503])("assignment action %s is never retried", async (status) => {
  const { changeArtworkAssignment } = await import("./artwork");
  fetchMock.mockResolvedValue({ ok: false, status });
  await expect(changeArtworkAssignment(9, "rollback", 42)).rejects.toMatchObject({ status });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("invalid action responses and timeouts are never retried", async () => {
  const { changeArtworkAssignment } = await import("./artwork");
  fetchMock.mockResolvedValueOnce({
    ok: true,
    json: async () => ({ assignmentId: 10, revision: "12" }),
  });
  await expect(changeArtworkAssignment(9, "withdraw")).rejects.toThrow(/Invalid assignment action/);
  fetchMock.mockRejectedValueOnce(new Error("timeout"));
  await expect(changeArtworkAssignment(9, "rollback", null)).rejects.toThrow("timeout");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
