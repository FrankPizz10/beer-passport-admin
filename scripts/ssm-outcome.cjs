// Only an explicit SSM success permits the release workflow to continue.
function classify(status) {
  if (status === 'Success') return 'success';
  if (['Failed', 'Cancelled', 'TimedOut', 'Cancelling'].includes(status)) return 'stop';
  return 'pending';
}
module.exports = { classify };
if (require.main === module) process.stdout.write(classify(process.argv[2]) + '\n');
