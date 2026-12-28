import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as library from '../src/index.ts';
import { checkSettings } from '../src/settings.ts';

const root = new URL('../', import.meta.url);
const readme = readFileSync(new URL('README.md', root), 'utf8');

/** The code blocks of one kind, in the order they appear. */
const blocks = (kind: string) =>
  [...readme.matchAll(new RegExp(`^\`\`\`${kind}\\n(.*?)^\`\`\``, 'gms'))].map(
    (match) => match[1]!,
  );

describe('the README', () => {
  test('shows output the tool really gives', () => {
    const shop = 'examples/palm-and-thread';
    const args = ['orders.csv', 'transactions.json', 'settlements.json'].flatMap((file) => [
      `--${file.split('.')[0]}`,
      `${shop}/${file}`,
    ]);
    const { stdout } = spawnSync(
      process.execPath,
      [
        'src/cli.ts',
        ...args,
        '--bank',
        `${shop}/bank.csv`,
        '--config',
        `${shop}/settings.json`,
      ].concat('--as-of', '2026-12-23'),
      { cwd: fileURLToPath(root), encoding: 'utf8' },
    );
    const shown = blocks('text').find((block) => block.startsWith('Checked for'))!;
    let position = 0;
    for (const line of shown.split('\n').filter((text) => text.trim() !== '...')) {
      const found = stdout.indexOf(`${line}\n`, position);
      assert.ok(found >= position, `not in the output, or out of order: ${line}`);
      position = found + line.length;
    }
  });

  test('lists every issue code, with the words the tool uses', () => {
    const rows = [...readme.matchAll(/^\| `([A-Z_]+)` \| (.*?) \| (.*?) \|$/gm)];
    const codes = Object.entries(library.ISSUE_CODES);
    assert.equal(rows.length, codes.length);
    const listed = Object.fromEntries(rows.map(([, code, ...words]) => [code, words]));
    const expected = codes.map(([code, { meaning, nextStep }]) => [code, [meaning, nextStep]]);
    assert.deepEqual(listed, Object.fromEntries(expected));
  });

  test('puts each issue code under the right heading', () => {
    const headings = { problem: 'Problems', review: 'Please review', info: 'Not due yet' };
    for (const [code, { severity }] of Object.entries(library.ISSUE_CODES)) {
      const before = readme.slice(0, readme.indexOf(`| \`${code}\` |`));
      const heading = before.match(/^### .*$/gm)!.at(-1);
      assert.equal(heading, `### ${headings[severity]}`, code);
    }
  });

  test('shows a settings file the tool accepts', () => {
    const [settings, ...others] = blocks('json');
    assert.equal(others.length, 0);
    const { options } = checkSettings(JSON.parse(settings!), 'README.md');
    const empty = { orders: [], transactions: [], settlements: [], asOf: '2026-12-28' };
    assert.doesNotThrow(() => library.reconcile({ ...empty, options }));
  });

  test('explains every option', () => {
    const types = readFileSync(new URL('src/types.ts', root), 'utf8');
    const group = /export interface ReconcileOptions \{(.*?)^\}/ms.exec(types)![1]!;
    const names = [...group.matchAll(/^ {2}(\w+)\?:/gm)].map((match) => match[1]!);
    assert.ok(names.length >= 7);
    for (const name of names) assert.match(readme, new RegExp(`^\\| \`${name}\` \\|`, 'm'));
  });

  test('has a code example that gives the answer it claims', async () => {
    const example = blocks('js').find((block) => block.includes("from 'paystack-recon'"))!;
    const claimed = /console\.log\((.*)\);\n\/\/ (.*)\n/.exec(example)!;
    const body = example.replace(/^import .*$/gm, '').replace(/console\.log\([\s\S]*$/, '');
    const result = new Function('reconcile', `${body}; return ${claimed[1]};`)(library.reconcile);
    assert.equal(result, claimed[2]);
  });

  test('carries the two notices', () => {
    assert.match(
      readme,
      /This is a checking aid, not accounting advice\. Review the flagged items\./,
    );
    assert.match(readme, /Unofficial\. Not affiliated with or endorsed by Paystack\./);
  });
});
