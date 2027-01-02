const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

test('pinned schema passes and deliberate drift fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bp-schema-pin-'));
  try {
    const schema = join(dir, 'schema.prisma');
    const original = readFileSync(join(__dirname, '../prisma/schema.prisma'));
    const verify = () => spawnSync(process.execPath, [join(__dirname, 'verify-prisma-schema.cjs'), schema], { encoding: 'utf8' });
    writeFileSync(schema, original);
    assert.equal(verify().status, 0);
    writeFileSync(schema, Buffer.concat([original, Buffer.from('\n// deliberate drift\n')]));
    const result = verify();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /digest mismatch/);
    const enumDrift = original.toString('utf8').replace('  FOLLOW_REQUEST\n', '  FOLLOW_REQUEST_CHANGED\n');
    assert.notEqual(enumDrift, original.toString('utf8'));
    writeFileSync(schema, enumDrift);
    const enumResult = verify();
    assert.equal(enumResult.status, 1);
    assert.match(enumResult.stderr, /digest mismatch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
