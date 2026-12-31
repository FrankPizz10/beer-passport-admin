// Exercise the Server's policy validator without a database or ingestion.
// Usage: node check-server-policy-contract.cjs <registry.json> <server-checkout> <server-sha>
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require("node:fs");
const { resolve, join } = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const hash = value => createHash("sha256").update(value).digest("hex");

async function main() {
  const [registryPath, serverPath, revision] = process.argv.slice(2);
  if (!registryPath || !serverPath || !/^[a-f0-9]{40}$/.test(revision || ""))
    throw new Error("Expected registry, Server checkout and full Server commit SHA");
  const root = resolve(serverPath);
  process.env.TS_NODE_PROJECT = join(root, "tsconfig.json");
  const serverRequire = createRequire(join(root, "package.json"));
  // The Admin API already pins ts-node for local tooling. Use it when the
  // Server checkout only has its build dependencies installed.
  let register;
  try { register = serverRequire.resolve("ts-node/register/transpile-only"); }
  catch { register = require.resolve("../../server/node_modules/ts-node/register/transpile-only"); }
  require(register);
  // Load the published validator and resolver from Git without changing the
  // Server worktree, which can contain uncommitted development changes.
  const ts = serverRequire("typescript");
  const loader = require.extensions[".ts"];
  const pinned = new Set(["review", "resolver"].map(name => join(root, "src/Artwork", name + ".ts")));
  require.extensions[".ts"] = (module, filename) => {
    if (!pinned.has(filename)) return loader(module, filename);
    const source = execFileSync("git", ["-C", root, "show", revision + ":src/Artwork/" + filename.split("/").pop()], { encoding: "utf8" });
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2015, esModuleInterop: true,
    }}).outputText;
    module._compile(compiled, filename);
  };
  const { registerPolicy } = serverRequire(join(root, "src/Artwork/review.ts"));
  const { globalArtworkRole } = serverRequire(join(root, "src/Artwork/resolver.ts"));
  const directory = mkdtempSync(join(tmpdir(), "beer-policy-contract-"));
  const file = join(directory, "registry.json");
  const db = { $transaction: async work => work({
    artwork_reviewed_policies: {
      findUnique: async () => null,
      create: async ({ data }) => ({ id: 1, ...data }),
    },
    artwork_lifecycle_events: { create: async () => ({}) },
  }) };
  async function check(docs, shouldPass) {
    const bytes = Buffer.from(JSON.stringify(docs));
    writeFileSync(file, bytes);
    process.env.ARTWORK_REVIEWED_POLICIES_FILE = file;
    process.env.ARTWORK_REVIEWED_POLICIES_SHA256 = hash(bytes);
    for (const doc of docs) {
      const document = JSON.stringify(doc);
      const result = registerPolicy(db, hash(document), "contract-test");
      if (shouldPass) assert.equal((await result).document, document);
      else await assert.rejects(result, /Invalid policy slot/);
    }
  }
  try {
    const docs = JSON.parse(readFileSync(registryPath, "utf8"));
    await check(docs, true);
    const assignments = JSON.parse(readFileSync(join(__dirname, "first-wave-assignments.json"), "utf8"));
    for (const item of assignments.assignments) {
      const doc = docs.find(d => d.artwork.identity === item.identity);
      assert.ok(doc && doc.artwork.role === item.role);
      assert.ok(doc.slots[item.derivative_slot]);
      if (item.assignment_target && !item.assignment_target.startsWith("avatar:"))
        assert.equal(globalArtworkRole(item.assignment_target), item.role);
      if (item.status === "library-only") assert.equal(item.assignment_target, null);
    }
    assert.equal(globalArtworkRole("global.unknown.slot"), undefined);
    const threePart = structuredClone(docs.find(d => d.artwork.identity === "VISA-01"));
    const wrongRole = structuredClone(threePart);
    wrongRole.slots["stamp.generic"].role = "scene";
    await check([wrongRole], false);
    threePart.slots["global.stamp.generic"] = threePart.slots["stamp.generic"];
    delete threePart.slots["stamp.generic"];
    for (const rule of Object.values(threePart.artwork.variants)) rule.slot = "global.stamp.generic";
    await check([threePart], false);
    console.log(`Server ${revision} validated ${docs.length} documents and rejected incompatible roles and three-part derivative slots`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
