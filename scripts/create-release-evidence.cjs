const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const [server, admin, baseServer, baseAdmin] = process.argv.slice(2);
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = /^[0-9a-f]{40}$/;
if (!server || !admin || !sha.test(baseServer) || !sha.test(baseAdmin)) throw Error('Invalid inputs');
// The reviewed A5.4 merge is the earliest accepted privacy safe Admin.
git(admin, 'merge-base', '--is-ancestor', '1253dc3a3cabc6e8f22b8a7f21fe5412a916275b', baseAdmin);
git(admin, 'merge-base', '--is-ancestor', baseAdmin, 'HEAD');
git(server, 'merge-base', '--is-ancestor', baseServer, 'HEAD');
function read(rev, file) { return execFileSync('git', ['-C', server, 'show', rev + ':' + file]); }
function source(rev, adminSha) {
  const names = git(server, 'ls-tree', '--name-only', rev + ':prisma/migrations').split('\n')
    .filter(n => /^\d{14}_/.test(n)).sort();
  return { server: rev, admin: adminSha, schema: hash(read(rev, 'prisma/schema.prisma')),
    migrations: names.map(name => ({ name, checksum: hash(read(rev, 'prisma/migrations/' + name + '/migration.sql')) })) };
}
const candidate = source(git(server, 'rev-parse', 'HEAD'), git(admin, 'rev-parse', 'HEAD'));
const adminSchema = hash(fs.readFileSync(path.join(admin, 'server/prisma/schema.prisma')));
const pin = require(path.resolve(admin, 'server/scripts/prisma-schema-pin.cjs'));
if (!sha.test(pin.revision) || pin.path !== 'prisma/schema.prisma') throw Error('Invalid schema pin');
git(server, 'merge-base', '--is-ancestor', pin.revision, candidate.server);
if (candidate.schema !== adminSchema || pin.sha256 !== adminSchema ||
    hash(read(pin.revision, pin.path)) !== pin.sha256) throw Error('Schema pin mismatch');
const evidence = { version: 1, privacyVerified: true, adminSchema,
  baseline: source(baseServer, baseAdmin), candidate };
process.stdout.write(JSON.stringify(evidence, null, 2) + '\n');
