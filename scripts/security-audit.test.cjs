const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateAudit } = require('./security-audit.cjs');

const report = {
  metadata: { vulnerabilities: { high: 1 } },
  vulnerabilities: {
    parent: { via: ['child'] },
    child: { via: [{ severity: 'high', url: 'https://github.com/advisories/GHSA-test' }] },
  },
};
const exception = {
  package: 'child', id: 'GHSA-test', severity: 'high',
  expires: '2027-03-31', reason: 'Reviewed build dependency',
};

test('blocks unreviewed, expired and escalated advisories', () => {
  assert.equal(evaluateAudit(report, [], '2027-01-01').blocked.length, 1);
  assert.equal(evaluateAudit(report, [exception], '2027-04-01').blocked.length, 1);
  assert.equal(evaluateAudit(report, [{ ...exception, severity: 'critical' }], '2027-01-01').blocked.length, 1);
});

test('accepts only the matching unexpired advisory', () => {
  assert.deepEqual(evaluateAudit(report, [exception], '2027-03-31'), { blocked: [], reviewed: 1 });
});

test('rejects incomplete audit reports', () => {
  assert.throws(() => evaluateAudit({ error: {} }, [], '2027-01-01'));
  assert.throws(() => evaluateAudit({ ...report, vulnerabilities: { parent: { via: ['missing'] } } }, [], '2027-01-01'));
});
