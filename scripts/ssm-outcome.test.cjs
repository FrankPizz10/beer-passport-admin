const test = require('node:test');
const assert = require('node:assert/strict');
const { classify } = require('./ssm-outcome.cjs');
test('only explicit SSM success advances', () => {
  assert.equal(classify('Success'), 'success');
  for (const status of ['Failed', 'Cancelled', 'TimedOut', 'Cancelling']) {
    assert.equal(classify(status), 'stop');
  }
  for (const status of [undefined, '', 'Pending', 'InProgress', 'Unknown', 'None']) {
    assert.equal(classify(status), 'pending');
  }
});
