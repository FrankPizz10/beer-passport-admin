// Measure approved 8-bit RGBA PNG masters with the Server ingestion radius rule.
// Usage: node measure-avatar-safe-circle.cjs <mapping.json> <masters-directory>
const { readFileSync, realpathSync } = require("node:fs");
const { basename, resolve, sep } = require("node:path");
const { createHash } = require("node:crypto");
const { inflateSync } = require("node:zlib");

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function measure(bytes) {
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw new Error("Expected PNG");
  let width, height;
  const chunks = [];
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(pos);
    const type = bytes.toString("ascii", pos + 4, pos + 8);
    if (pos + 12 + size > bytes.length) throw new Error("Truncated PNG");
    if (type === "IHDR") {
      width = bytes.readUInt32BE(pos + 8);
      height = bytes.readUInt32BE(pos + 12);
      if (width !== 1024 || height !== 1024 ||
          !bytes.subarray(pos + 16, pos + 21).equals(Buffer.from([8, 6, 0, 0, 0])))
        throw new Error("Expected 1024 square noninterlaced RGBA PNG");
    }
    if (type === "IDAT") chunks.push(bytes.subarray(pos + 8, pos + 8 + size));
    pos += 12 + size;
    if (type === "IEND") break;
  }
  const stride = width * 4;
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error("Invalid PNG data length");
  let previous = Buffer.alloc(stride), row = Buffer.alloc(stride), radiusSquared = 0;
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1), filter = raw[start];
    if (filter > 4) throw new Error("Invalid PNG filter");
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? row[x - 4] : 0;
      const b = previous[x], c = x >= 4 ? previous[x - 4] : 0;
      const prediction = [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter];
      row[x] = (raw[start + 1 + x] + prediction) & 255;
    }
    for (let x = 0; x < width; x++) {
      if (!row[x * 4 + 3]) continue;
      const dx = Math.abs(x + 0.5 - width / 2) + 0.5;
      const dy = Math.abs(y + 0.5 - height / 2) + 0.5;
      radiusSquared = Math.max(radiusSquared, dx * dx + dy * dy);
    }
    [previous, row] = [row, previous];
  }
  if (!radiusSquared) throw new Error("Empty avatar");
  return { width, height, radius_squared: radiusSquared,
    radius_px: Number(Math.sqrt(radiusSquared).toFixed(3)),
    within_safe_circle: radiusSquared <= (width * 0.4) ** 2 };
}

function main() {
  const [mappingPath, masterDir] = process.argv.slice(2);
  if (!mappingPath || !masterDir) throw new Error("Expected mapping and masters directory");
  const mapping = JSON.parse(readFileSync(mappingPath, "utf8"));
  const root = realpathSync(masterDir);
  const results = [];
  const avatars = mapping.filter(d => d.artwork.role === "avatar");
  const expected = Array.from({ length: 13 }, (_, i) => "AV-" + String(i + 1).padStart(2, "0"));
  if (avatars.length !== 13 || expected.some(id => !avatars.some(d => d.artwork.identity === id)))
    throw new Error("Expected all 13 curated avatars");
  for (const { artwork } of avatars) {
    for (const variant of ["day", "night"]) {
      const rule = artwork.variants[variant];
      if (!rule || basename(rule.sourceId) !== rule.sourceId) throw new Error("Invalid master name");
      const file = realpathSync(resolve(root, rule.sourceId));
      if (!file.startsWith(root + sep)) throw new Error("Master outside directory");
      const bytes = readFileSync(file);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (sha256 !== rule.sha256) throw new Error("Master hash mismatch for " + artwork.identity);
      results.push({ identity: artwork.identity, variant, sha256, ...measure(bytes) });
    }
  }
  const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  results.sort((a, b) => compare(a.identity, b.identity) || compare(a.variant, b.variant));
  process.stdout.write(JSON.stringify(results, null, 2) + "\n");
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { measure };
