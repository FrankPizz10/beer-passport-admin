import { auth } from "../Firebase/firebase";
import { getArtworkAsset, getArtworkAssets, getArtworkVersion } from "./artwork";

jest.mock("../Firebase/firebase", () => ({ auth: { currentUser: null } }));

const originalUrl = process.env.REACT_APP_SERVER_URL;
const token = jest.fn().mockResolvedValue("test-token");
const fetchMock = jest.fn();
const originalFetch = global.fetch;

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
