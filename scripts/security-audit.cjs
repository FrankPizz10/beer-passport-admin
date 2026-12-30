// Audit the committed lockfile. Exceptions identify individual advisories and expire.
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const exceptions = require('./security-audit-exceptions.json');

function evaluateAudit(report, exceptionsForProject, today) {
  if (report.error || !report.metadata?.vulnerabilities || !report.vulnerabilities) {
    throw new Error('npm audit did not return a valid advisory report');
  }
  const blocked = [];
  const seen = new Set();
  for (const [name, finding] of Object.entries(report.vulnerabilities)) {
    for (const advisory of finding.via) {
      if (typeof advisory === 'string') {
        if (!report.vulnerabilities[advisory]) throw new Error('Incomplete advisory chain');
        continue;
      }
      if (!['high', 'critical'].includes(advisory.severity)) continue;
      const id = advisory.url?.split('/').pop();
      if (!id) throw new Error('Advisory has no identifier');
      const key = name + ':' + id;
      if (seen.has(key)) continue;
      seen.add(key);
      const exception = exceptionsForProject.find(item =>
        item.package === name && item.id === id && item.severity === advisory.severity);
      if (!exception?.reason || !exception.expires || exception.expires < today) {
        blocked.push({ package: name, id, severity: advisory.severity });
      }
    }
  }
  return { blocked, reviewed: seen.size };
}

function main(project) {
  if (!['client', 'api'].includes(project)) throw new Error('Specify client or api');
  const root = path.resolve(__dirname, '..');
  const cwd = project === 'api' ? path.join(root, 'server') : root;
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['audit', '--package-lock-only', '--json'], { cwd, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
  if (result.error || ![0, 1].includes(result.status)) throw new Error('npm audit could not run');
  let report;
  try { report = JSON.parse(result.stdout); } catch { throw new Error('Invalid npm audit output'); }
  const { blocked, reviewed } = evaluateAudit(report, exceptions[project], new Date().toISOString().slice(0, 10));
  console.log(project + ' audit: ' + JSON.stringify(report.metadata.vulnerabilities));
  console.log('High/critical advisories reviewed: ' + reviewed + ', blocked: ' + blocked.length);
  for (const item of blocked) console.error(item.package + ' ' + item.id + ' ' + item.severity);
  if (blocked.length) process.exitCode = 1;
}

if (require.main === module) {
  try { main(process.argv[2]); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { evaluateAudit };
