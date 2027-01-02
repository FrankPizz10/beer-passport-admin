// Pure release policy. Evidence is accepted only after the workflow authenticates
// the successful compatibility run and verifies image provenance.
const { createHash } = require('node:crypto');
const sha = /^[0-9a-f]{40}$/;
const digest = /^sha256:[0-9a-f]{64}$/;
const hash = /^[0-9a-f]{64}$/;
const unsafe = new Set(['27c6a49659bab8d061df109f416382a9e84251b5',
  'a6500749e32f9ea0798545d0c21328c6cbc673dd']);
function requireThat(value, message) { if (!value) throw new Error(message); }
function chain(value) {
  requireThat(Array.isArray(value) && value.length > 0, 'Missing migration chain');
  let previous = '';
  for (const entry of value) {
    requireThat(entry && /^\d{14}_[a-z0-9_]+$/.test(entry.name) &&
      hash.test(entry.checksum) && entry.name > previous, 'Invalid migration chain');
    previous = entry.name;
  }
}
function plan(e, request) {
  requireThat(e && e.version === 1 && e.privacyVerified === true, 'Missing safe compatibility evidence');
  for (const side of ['baseline', 'candidate']) {
    const x = e[side];
    requireThat(x && sha.test(x.server) && sha.test(x.admin) && hash.test(x.schema), 'Invalid source identity');
    requireThat(!unsafe.has(x.admin), 'Unsafe historical Admin');
    chain(x.migrations);
  }
  const before = e.baseline.migrations, after = e.candidate.migrations;
  requireThat(before.length <= after.length && before.every((x, i) =>
    x.name === after[i].name && x.checksum === after[i].checksum), 'Migration history changed');
  requireThat(e.candidate.schema === e.adminSchema, 'Admin schema pin differs from Server');
  requireThat(['server', 'admin', 'database', 'full'].includes(request.mode), 'Invalid mode');
  requireThat(['forward', 'rollback'].includes(request.direction), 'Invalid direction');
  const { mode, direction } = request;
  const selected = { server: mode === 'server' || mode === 'full' || (mode === 'database' && request.server === true),
    admin: mode === 'admin' || mode === 'full' || (mode === 'database' && request.admin === true) };
  requireThat(selected.server || selected.admin, 'No API selected');
  const migrate = direction === 'forward' && (mode === 'database' || (mode === 'full' && after.length > before.length));
  requireThat(mode !== 'database' || after.length > before.length, 'Database mode requires pending migrations');
  requireThat(before.length !== after.length || e.baseline.schema === e.candidate.schema,
    'Schema changed without a migration');
  requireThat(direction !== 'forward' || (mode !== 'server' && mode !== 'admin') || after.length === before.length,
    'Selective release requires the target schema already installed');
  requireThat(direction !== 'rollback' || !migrate, 'Database rollback is forbidden');
  for (const side of ['baseline', 'candidate']) for (const api of ['server', 'admin']) {
    requireThat(digest.test(request.images?.[side]?.[api]), 'Invalid image digest');
  }
  requireThat(digest.test(request.migration), 'Invalid migration digest');
  if (mode === 'full') {
    requireThat(['compatible', 'publication-held'].includes(request.frontend) &&
      typeof request.frontendEvidence === 'string' && /^https:\/\/[^\s]+$/.test(request.frontendEvidence),
      'Full release requires reviewed frontend compatibility or a publication hold with evidence');
  }
  const from = direction === 'forward' ? 'baseline' : 'candidate';
  const to = direction === 'forward' ? 'candidate' : 'baseline';
  // All four API combinations are rehearsed on the candidate schema.
  requireThat(direction !== 'rollback' || ['server', 'admin', 'full'].includes(mode),
    'Database rollback is forbidden');
  const current = {}, target = {};
  for (const api of ['server', 'admin']) {
    current[api] = { sha: e[from][api], digest: request.images[from][api] };
    const side = selected[api] ? to : from;
    target[api] = { sha: e[side][api], digest: request.images[side][api] };
  }
  return { version: 1, mode, direction, selected, migrate, current, target,
    migration: request.migration, migrationSource: e.candidate.server,
    schema: e.candidate.schema, before, after };
}
function canonicalHash(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
module.exports = { plan, canonicalHash };
if (require.main === module) {
  const fs = require('node:fs');
  try {
    const result = plan(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')),
      JSON.parse(fs.readFileSync(process.argv[3], 'utf8')));
    process.stdout.write(JSON.stringify(result) + '\n');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
