import { auth } from "../Firebase/firebase";
import {
  getArtworkAsset,
  getArtworkAssets,
  getArtworkPreview,
  getArtworkVersion,
  getArtworkPolicy,
  registerArtworkPolicy,
  ingestArtwork,
  changeArtworkAsset,
  changeArtworkVersion,
} from "./artwork";

test.each([["approve"], ["retire"], ["restore"]] as const)(
  "posts version %s with an empty body",
  async (action) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ revision: "12" }) });
    await expect(changeArtworkVersion(8, action)).resolves.toEqual({ revision: "12" });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://server.example.test/admin/artwork/versions/8/${action}`,
      expect.objectContaining({ method: "POST", body: "{}", redirect: "error", cache: "no-store" }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  },
);

test("posts asset retirement and restoration with the selected version only", async () => {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ revision: "13" }) });
  await changeArtworkAsset(3, "retire");
  await changeArtworkAsset(3, "restore", 7);
  expect(fetchMock.mock.calls[0]).toEqual([
    "https://server.example.test/admin/artwork/assets/3/retire",
    expect.objectContaining({ method: "POST", body: "{}" }),
  ]);
  expect(fetchMock.mock.calls[1]).toEqual([
    "https://server.example.test/admin/artwork/assets/3/restore",
    expect.objectContaining({ method: "POST", body: '{"versionId":7}' }),
  ]);
  expect(() => changeArtworkAsset(3, "restore")).toThrow("Invalid artwork ID");
});

test.each([403, 409, 422, 503])("lifecycle status %s is surfaced without retry", async (status) => {
  fetchMock.mockResolvedValue({ ok: false, status });
  await expect(changeArtworkVersion(8, "approve")).rejects.toMatchObject({ status });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("invalid or lost mutation responses are never retried", async () => {
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ revision: 12 }) });
  await expect(changeArtworkVersion(8, "approve")).rejects.toThrow(
    "Invalid artwork lifecycle response",
  );
  fetchMock.mockRejectedValueOnce(new Error("offline"));
  await expect(changeArtworkAsset(3, "retire")).rejects.toThrow("offline");
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));

const originalUrl = process.env.REACT_APP_SERVER_URL;
const token = jest.fn().mockResolvedValue("test-token");
const fetchMock = jest.fn();
const originalFetch = global.fetch;
const originalStorage = process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS;

beforeEach(() => {
  process.env.REACT_APP_SERVER_URL = "https://server.example.test";
  Object.assign(auth, { currentUser: { getIdToken: token } });
  token.mockReset().mockResolvedValue("test-token");
  fetchMock
    .mockReset()
    .mockResolvedValue({ ok: true, json: async () => ({ results: [], next: null }) });
  global.fetch = fetchMock as typeof fetch;
});

afterEach(() => {
  if (originalUrl === undefined) delete process.env.REACT_APP_SERVER_URL;
  else process.env.REACT_APP_SERVER_URL = originalUrl;
  if (originalStorage === undefined) delete process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS;
  else process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = originalStorage;
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

test("reads cursor pages from the canonical origin with a non-redirectable token", async () => {
  await getArtworkAssets(42);
  expect(fetchMock).toHaveBeenCalledWith(
    "https://server.example.test/admin/artwork/assets?limit=50&after=42",
    expect.objectContaining({
      method: "GET",
      headers: { Authorization: "Bearer test-token" },
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    }),
  );
});

test.each([
  "https://server.example.test.evil.test/path",
  "https://user:password@server.example.test",
  "http://server.example.test",
  "https://server.example.test/?redirect=evil",
  "not a URL",
])("rejects invalid origin %s before obtaining a token", async (url) => {
  process.env.REACT_APP_SERVER_URL = url;
  await expect(getArtworkAsset(1)).rejects.toThrow(/server URL/);
  expect(token).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("does not request data without a current user", async () => {
  Object.assign(auth, { currentUser: null });
  await expect(getArtworkVersion(2)).rejects.toMatchObject({ status: 401 });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("does not send a token after the user changes", async () => {
  token.mockImplementationOnce(async () => {
    Object.assign(auth, { currentUser: null });
    return "old-token";
  });
  await expect(getArtworkAsset(1)).rejects.toMatchObject({ status: 401 });
  expect(fetchMock).not.toHaveBeenCalled();
});

test("rejects invalid IDs and reports access denial", async () => {
  expect(() => getArtworkAsset(-1)).toThrow("Invalid artwork ID");
  fetchMock.mockResolvedValue({ ok: false, status: 403 });
  await expect(getArtworkVersion(5)).rejects.toMatchObject({ status: 403 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("allows the loopback development origin", async () => {
  process.env.REACT_APP_SERVER_URL = "http://127.0.0.1:3000";
  await getArtworkAsset(7);
  expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:3000/admin/artwork/assets/7");
});

const hash = "a".repeat(64);
const preview = {
  assetId: 3,
  versionId: 8,
  variant: "day",
  derivative: {
    id: 7,
    slot_class: "avatar.small",
    width: 128,
    height: 128,
    format: "png",
    byte_size: 40,
    sha256: hash,
  },
};
const path = `/bucket/artwork/assets/3/versions/8/derivatives/day/avatar_small/128/${hash}`;
const signed = `https://storage.example.test${path}?X-Amz-Signature=secret`;

test.each([
  ["global.scene.default", "global_scene_default"],
  ["global.glassware.default", "global_glassware_default"],
  ["global.stamp.generic", "global_stamp_generic"],
  ["home.hero", "home_hero"],
  ["passport.cover", "passport_cover"],
  ["app.icon", "app_icon"],
  ["app.splash", "app_splash"],
  ["screen.empty_state", "screen_empty_state"],
  ["screen.recovery", "screen_recovery"],
])("previews the server derivative key for %s", async (slot, tokenSlot) => {
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  const url = `https://storage.example.test/bucket/artwork/assets/3/versions/8/derivatives/day/${tokenSlot}/128/${hash}?signature=test`;
  const blob = new Blob(["png"], { type: "image/png" });
  fetchMock
    .mockResolvedValueOnce({ ok: true, json: async () => ({ url, expiresIn: 120 }) })
    .mockResolvedValueOnce({
      ok: true,
      headers: { get: () => "image/png" },
      blob: async () => blob,
    });
  const result = await getArtworkPreview({
    ...preview,
    derivative: { ...preview.derivative, slot_class: slot },
  });
  expect(result.blob).toBe(blob);
  expect(fetchMock.mock.calls[1][0]).toBe(url);
});

test.each(["global.scene/../default", "global.scene.default?x", "Global.scene.default"])(
  "rejects an invalid derivative slot %s before requesting access",
  async (slot) => {
    process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
    await expect(
      getArtworkPreview({ ...preview, derivative: { ...preview.derivative, slot_class: slot } }),
    ).rejects.toThrow("Invalid artwork derivative");
    expect(fetchMock).not.toHaveBeenCalled();
  },
);

test("rejects a signed URL for a different global slot", async () => {
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  const url = `https://storage.example.test/artwork/assets/3/versions/8/derivatives/day/global_glassware_default/128/${hash}`;
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ url, expiresIn: 120 }) });
  await expect(
    getArtworkPreview({
      ...preview,
      derivative: { ...preview.derivative, slot_class: "global.scene.default" },
    }),
  ).rejects.toThrow("Invalid artwork preview response");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("requests a derivative with Firebase authorization and fetches only from trusted storage without credentials", async () => {
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  const blob = new Blob(["png"], { type: "image/png" });
  fetchMock
    .mockResolvedValueOnce({ ok: true, json: async () => ({ url: signed, expiresIn: 120 }) })
    .mockResolvedValueOnce({
      ok: true,
      headers: { get: () => "image/png" },
      blob: async () => blob,
    });
  const result = await getArtworkPreview(preview);
  expect(result.blob).toBe(blob);
  expect(result.expiresAt).toBeGreaterThan(Date.now());
  expect(fetchMock.mock.calls[0]).toEqual([
    "https://server.example.test/admin/artwork/derivatives/7/preview",
    expect.objectContaining({
      method: "POST",
      body: "{}",
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      redirect: "error",
      cache: "no-store",
    }),
  ]);
  expect(fetchMock.mock.calls[1]).toEqual([
    signed,
    expect.objectContaining({
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    }),
  ]);
  expect(fetchMock.mock.calls[1][1].headers).toBeUndefined();
});

test.each([
  `https://storage.example.test.evil.test${path}`,
  `https://user@storage.example.test${path}`,
  `https://storage.example.test${path.replace("derivatives/day/avatar_small/128", "masters/day")}`,
  `https://storage.example.test${path.replace("versions/8", "versions/9")}`,
  `https://storage.example.test${path}#fragment`,
])("rejects untrusted or non-derivative preview responses", async (url) => {
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ url, expiresIn: 120 }) });
  await expect(getArtworkPreview(preview)).rejects.toThrow("Invalid artwork preview response");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("fails closed without configured storage and on denied requests", async () => {
  delete process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS;
  await expect(getArtworkPreview(preview)).rejects.toThrow("storage is not configured");
  expect(fetchMock).not.toHaveBeenCalled();
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  fetchMock.mockResolvedValueOnce({ ok: false, status: 403 });
  await expect(getArtworkPreview(preview)).rejects.toMatchObject({ status: 403 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("sanitizes storage failures and requires a fresh authorized request to retry", async () => {
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  fetchMock
    .mockResolvedValueOnce({ ok: true, json: async () => ({ url: signed, expiresIn: 120 }) })
    .mockRejectedValueOnce(new Error(signed))
    .mockResolvedValueOnce({ ok: false, status: 401 });
  await expect(getArtworkPreview(preview)).rejects.toThrow("Preview storage is unavailable");
  await expect(getArtworkPreview(preview)).rejects.toMatchObject({ status: 401 });
  expect(fetchMock.mock.calls[2][0]).toContain("/derivatives/7/preview");
});

test("rejects expired and non-image storage responses", async () => {
  process.env.REACT_APP_ARTWORK_STORAGE_ORIGINS = "https://storage.example.test";
  fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ url: signed, expiresIn: 0 }) });
  await expect(getArtworkPreview(preview)).rejects.toThrow("Invalid artwork preview response");
  fetchMock
    .mockResolvedValueOnce({ ok: true, json: async () => ({ url: signed, expiresIn: 120 }) })
    .mockResolvedValueOnce({ ok: false, status: 403, headers: { get: () => "text/xml" } });
  await expect(getArtworkPreview(preview)).rejects.toThrow("Preview storage is unavailable");
});

test("registers only a digest and submits only canonical ingestion fields", async () => {
  const digest = "a".repeat(64);
  await registerArtworkPolicy(digest);
  await getArtworkPolicy(4);
  await ingestArtwork(4, { day: { entry: {} as never, base64: "AQID" } });
  expect(fetchMock.mock.calls[0]).toEqual([
    "https://server.example.test/admin/artwork/policies",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ sha256: digest }),
      headers: { Authorization: "Bearer test-token", "Content-Type": "application/json" },
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
    }),
  ]);
  expect(fetchMock.mock.calls[1][0]).toBe("https://server.example.test/admin/artwork/policies/4");
  expect(fetchMock.mock.calls[2][1].body).toBe(
    JSON.stringify({
      policyId: 4,
      submissions: { day: { entry: {}, base64: "AQID" } },
    }),
  );
});

test("rejects invalid digests and IDs before requesting a token", () => {
  expect(() => registerArtworkPolicy("not-a-digest")).toThrow(/SHA-256/);
  expect(() => getArtworkPolicy(-1)).toThrow(/Invalid artwork ID/);
  expect(() => ingestArtwork(0, {})).toThrow(/Invalid artwork ID/);
  expect(token).not.toHaveBeenCalled();
});

test("surfaces server validation errors without retrying an ingestion", async () => {
  fetchMock.mockResolvedValue({
    ok: false,
    status: 422,
    json: async () => ({ error: { code: "invalid_ingestion", message: "Invalid variant set." } }),
  });
  await expect(ingestArtwork(4, {})).rejects.toMatchObject({ status: 422 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("aborts a timed-out ingestion without retrying", async () => {
  jest.useFakeTimers();
  try {
    fetchMock.mockImplementation(
      (_url: string, options: RequestInit) =>
        new Promise((_resolve, reject) => {
          options.signal?.addEventListener("abort", () => reject(new Error("Timed out")));
        }),
    );
    const pending = ingestArtwork(4, {});
    for (let i = 0; i < 10 && !fetchMock.mock.calls.length; i++) await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const rejected = pending.catch((error: Error) => error.message);
    jest.advanceTimersByTime(135000);
    expect(await rejected).toBe("Timed out");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});
