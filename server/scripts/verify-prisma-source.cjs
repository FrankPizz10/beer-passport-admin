// Public, immutable source verification. Generation itself remains offline.
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const pin = require('./prisma-schema-pin.cjs');

async function main() {
  const url = `https://raw.githubusercontent.com/FrankPizz10/beer-passport-server/${pin.revision}/${pin.path}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Server schema fetch failed: HTTP ${response.status}`);
  const source = Buffer.from(await response.arrayBuffer());
  const local = readFileSync(join(__dirname, '../prisma/schema.prisma'));
  if (createHash('sha256').update(source).digest('hex') !== pin.sha256 || !source.equals(local)) {
    throw new Error('Server schema differs from the pinned digest or Admin copy');
  }
  console.log('Immutable Server schema matches the pinned Admin input');
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
