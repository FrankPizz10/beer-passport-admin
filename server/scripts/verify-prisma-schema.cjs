const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Server revision 2e2f88cac6a9696c8f8d7d0cc5c22b162ee3d3d3,
// prisma/schema.prisma. Replace both values only after reviewing the source.
const expected = '3a733a1031842a75ac026bf9a533e208e87b3fc2f3084540148c45cf3fc831cd';
const actual = createHash('sha256').update(readFileSync(join(__dirname, '../prisma/schema.prisma'))).digest('hex');
if (actual !== expected) {
  console.error('Pinned Server Prisma schema digest mismatch');
  process.exit(1);
}
console.log('Pinned Server Prisma schema digest verified');
