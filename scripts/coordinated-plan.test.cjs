const test = require('node:test');
const assert = require('node:assert/strict');
const { plan } = require('./coordinated-plan.cjs');
const h = 'a'.repeat(64), s = 'b'.repeat(40), d = 'sha256:' + h;
const first = { name: '20261027000001_init', checksum: h };
const next = { name: '20261229000001_artwork_review', checksum: h };
function fixture(pending = false) {
  const evidence = { version: 1, privacyVerified: true, adminSchema: h,
    baseline: { server: s, admin: s, schema: h, migrations: [first] },
    candidate: { server: 'c'.repeat(40), admin: 'd'.repeat(40), schema: h,
      migrations: pending ? [first, next] : [first] } };
  const request = { mode: 'server', direction: 'forward', migration: d, frontend: 'publication-held', frontendEvidence: 'https://example.invalid/review',
    images: { baseline: { server: d, admin: d }, candidate: { server: d, admin: d } } };
  return { evidence, request };
}
for (const mode of ['server', 'admin', 'full', 'database']) test(mode, () => {
  const { evidence, request } = fixture(mode === 'database' || mode === 'full');
  Object.assign(request, { mode, server: true, admin: false });
  const p = plan(evidence, request);
  assert.equal(p.migrate, mode === 'database' || mode === 'full');
  assert.equal(p.selected.server, mode !== 'admin');
  assert.equal(p.selected.admin, mode === 'admin' || mode === 'full');
});
test('rejects invalid digest, changed history, unsafe Admin, drift and rollback across migrations', () => {
  for (const mutate of [
    (e,r) => { r.images.candidate.admin = 'latest'; },
    e => { e.candidate.migrations[0] = { ...first, checksum: 'f'.repeat(64) }; },
    e => { e.baseline.admin = '27c6a49659bab8d061df109f416382a9e84251b5'; },
    e => { e.adminSchema = 'f'.repeat(64); },
    (e,r) => { r.mode = 'server'; },
    (e,r) => { r.mode = 'database'; r.direction = 'rollback'; },
  ]) {
    const { evidence, request } = fixture(true);
    request.mode = 'database'; request.server = true;
    mutate(evidence, request);
    assert.throws(() => plan(evidence, request));
  }
});
test('same schema permits tested image rollback without migrations', () => {
  const { evidence, request } = fixture();
  Object.assign(request, { mode: 'admin', direction: 'rollback' });
  assert.equal(plan(evidence, request).migrate, false);
});

test('full release requires a frontend publication decision', () => {
  const { evidence, request } = fixture();
  request.mode = 'full';
  delete request.frontend;
  assert.throws(() => plan(evidence, request));
});
test('tested image rollback retains the migrated schema', () => {
  const { evidence, request } = fixture(true);
  Object.assign(request, { mode: 'admin', direction: 'rollback' });
  const p = plan(evidence, request);
  assert.equal(p.migrate, false);
  assert.deepEqual(p.after, evidence.candidate.migrations);
});

test('historical Admin images cannot be selected for rollback', () => {
  for (const historical of [
    '27c6a49659bab8d061df109f416382a9e84251b5',
    'a6500749e32f9ea0798545d0c21328c6cbc673dd',
  ]) {
    const { evidence, request } = fixture(true);
    evidence.baseline.admin = historical;
    Object.assign(request, { mode: 'admin', direction: 'rollback' });
    assert.throws(() => plan(evidence, request), /Unsafe historical Admin/);
  }
});
