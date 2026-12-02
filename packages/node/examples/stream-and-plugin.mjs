import { createOutputGuard } from '../dist/index.js';

const incremental = createOutputGuard({ streaming: 'INCREMENTAL' });
for await (const safeText of incremental.wrapStream(['Hello!\nContact user@', 'example.test.'])) {
  process.stdout.write(safeText);
}
process.stdout.write('\n');

const businessRules = createOutputGuard({
  plugins: [{
    name: 'internal-draft',
    validate: ({ output }) => output.includes('internal draft') ? { action: 'BLOCK' } : null
  }]
});

const session = businessRules.stream();
session.push('This is an ');
session.push('internal draft.');
const final = await session.flush();
console.log(final.summary.decision);
