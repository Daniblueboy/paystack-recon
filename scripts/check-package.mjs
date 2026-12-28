// Packs the library, installs it in an empty project, and uses it the way a new user would.
// Run it with: npm run check:package

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const shop = join(root, 'examples', 'palm-and-thread');
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run this with: npm run check:package');

function run(args, folder, expectedStatus = 0) {
  const result = spawnSync(process.execPath, args, { cwd: folder, encoding: 'utf8' });
  assert.equal(
    result.status,
    expectedStatus,
    `${args.join(' ')}\n${result.stdout}${result.stderr}`,
  );
  return result.stdout;
}

const project = mkdtempSync(join(tmpdir(), 'paystack-recon-package-'));
try {
  const [packed] = JSON.parse(run([npm, 'pack', '--json', '--pack-destination', project], root));

  // Only the built library and its documents may be published.
  const documents = ['CHANGELOG.md', 'LICENSE', 'README.md', 'package.json'];
  const files = packed.files.map((file) => file.path);
  const unexpected = files.filter(
    (file) => !documents.includes(file) && !/^dist\/[\w-]+(\.d\.ts|\.js)$/.test(file),
  );
  assert.deepEqual(unexpected, []);
  for (const file of [...documents, 'dist/index.js', 'dist/fetch.js', 'dist/cli.js']) {
    assert.ok(files.includes(file), `${file} is missing from the package`);
  }

  writeFileSync(join(project, 'package.json'), '{ "private": true, "type": "module" }');
  run([npm, 'install', '--no-audit', '--no-fund', join(project, packed.filename)], project);

  const usage = `
    import { ISSUE_CODES, InputError, reconcile } from 'paystack-recon';
    import { PaystackFetchError, fetchPaystackData } from 'paystack-recon/fetch';
    const parts = [ISSUE_CODES, InputError, reconcile, PaystackFetchError, fetchPaystackData];
    console.log(parts.filter(Boolean).length);`;
  assert.equal(run(['--input-type=module', '--eval', usage], project).trim(), '5');

  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const command = [npm, 'exec', '--no', '--', 'paystack-recon'];
  assert.equal(run([...command, '--version'], project).trim(), version);

  const inputs = ['orders.csv', 'transactions.json', 'settlements.json', 'bank.csv'].flatMap(
    (file) => [`--${file.split('.')[0]}`, join(shop, file)],
  );
  const settings = ['--config', join(shop, 'settings.json'), '--as-of', '2026-12-23'];
  run([...command, ...inputs, ...settings, '--out', 'report.csv'], project, 2);
  const report = readFileSync(join(project, 'report.csv'), 'utf8');
  assert.equal(
    report.trim().split('\r\n').length,
    13,
    'the report should have a header and 12 rows',
  );

  console.log(`The package works: ${files.length} files, ${Math.round(packed.size / 1024)} kB.`);
} finally {
  rmSync(project, { recursive: true, force: true });
}
