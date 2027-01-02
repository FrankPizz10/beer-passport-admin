const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const pin = require('./prisma-schema-pin.cjs');

const schema = process.argv[2] || join(__dirname, '../prisma/schema.prisma');
const actual = createHash('sha256').update(readFileSync(schema)).digest('hex');
if (actual !== pin.sha256) {
  console.error('Pinned Server Prisma schema digest mismatch');
  process.exit(1);
}
console.log('Pinned Server Prisma schema digest verified');
