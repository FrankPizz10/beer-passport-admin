import { readFileSync } from 'fs';
import { BatchPolicy, BatchSnapshot, planCatalogBatch, ResearchInput } from '../src/catalogBatchPlan';

// No credentials, network calls, or database writes. Redirect stdout to a private file if needed.
function main(args: string[]) {
  const options: Record<string, string> = {};
  const allowed = new Set(['--snapshot', '--research', '--policy', '--limit', '--after-id', '--ids']);
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!allowed.has(key) || !value || value.startsWith('--') || key in options) throw new Error('Invalid arguments');
    options[key] = value;
  }
  if (!options['--snapshot'] || !options['--research'] || !options['--policy']) {
    throw new Error('Required: --snapshot FILE --research FILE --policy FILE [--limit 100] [--after-id 0 | --ids 1,2]');
  }
  const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
  const snapshot = read(options['--snapshot']) as BatchSnapshot;
  const research = read(options['--research']) as ResearchInput;
  const policy = read(options['--policy']) as BatchPolicy;
  const ids = options['--ids']?.split(',').map(v => /^\d+$/.test(v) ? Number(v) : NaN);
  const result = planCatalogBatch(snapshot, research, policy, Number(options['--limit'] ?? 100),
    Number(options['--after-id'] ?? 0), ids);
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}
try { main(process.argv.slice(2)); }
catch (error) {
  process.stderr.write('Catalog batch planning failed: ' + (error instanceof Error ? error.message : 'invalid input') + '\n');
  process.exitCode = 1;
}
