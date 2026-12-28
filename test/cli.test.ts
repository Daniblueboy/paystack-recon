import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/csv.ts';
import type { Settlement, Transaction } from '../src/index.ts';
import { payment, settlement } from './helpers.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const folders: string[] = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

type Files = Record<string, string | Uint8Array>;

/** The clean chain from the core tests, as files. */
function cleanFiles(): Files {
  const paid = payment(1001, 'ORD-1');
  return {
    'orders.csv': 'reference,amount,currency\nORD-1,"5,000.00",NGN\n',
    'transactions.json': JSON.stringify([paid]),
    'settlements.json': JSON.stringify([settlement(501, [paid])]),
    'bank.csv': 'date,narration,amount,currency\n2026-12-15,NIP PAYSTACK,"4,825.00",NGN\n',
  };
}

const ALL = [
  '--orders',
  'orders.csv',
  '--transactions',
  'transactions.json',
  '--settlements',
  'settlements.json',
  '--bank',
  'bank.csv',
  '--as-of',
  '2026-12-28',
];

/** Runs the real program in a new folder that holds only these files. */
function run(files: Files, args: readonly string[] = ALL) {
  const folder = mkdtempSync(join(tmpdir(), 'paystack-recon-'));
  folders.push(folder);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(folder, name), content);
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
    cwd: folder,
    encoding: 'utf8',
  });
  return {
    folder,
    status,
    stdout,
    stderr,
    read: (name: string) => readFileSync(join(folder, name), 'utf8'),
  };
}

function assertRefused(result: ReturnType<typeof run>, message: RegExp): void {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, message);
  assert.doesNotMatch(result.stderr, /\n +at /, 'should not show a stack trace');
  assert.equal(result.stdout, '');
}

describe('exit codes', () => {
  test('0 when every order reached the bank', () => {
    const { status, stdout, stderr } = run(cleanFiles());
    assert.equal(stderr, '');
    assert.equal(status, 0);
    assert.match(stdout, /Reached the bank +1 +NGN 5,000\.00/);
    assert.match(stdout, /No problems found/);
  });

  test('2 when something needs attention', () => {
    const files = { ...cleanFiles(), 'bank.csv': 'date,amount,currency\n2026-12-15,1.00,NGN\n' };
    const { status, stdout } = run(files);
    assert.equal(status, 2);
    assert.match(stdout, /BANK_CREDIT_NOT_FOUND\n +Settlement 501 .*\n +Next: /);
  });

  test('2 when something only needs a closer look', () => {
    const paid = payment(1001, 'ORD-1');
    const unclear = settlement(501, [paid], { deductions: 100 });
    const { status, stdout } = run({
      ...cleanFiles(),
      'settlements.json': JSON.stringify([unclear]),
    });
    assert.equal(status, 2);
    assert.match(stdout, /PLEASE REVIEW \(1\)/);
    assert.doesNotMatch(stdout, /PROBLEMS|No problems/);
  });

  test('0 when money is only waiting, and it says so', () => {
    const args = ALL.with(-1, '2026-12-15');
    const { status, stdout } = run({ ...cleanFiles(), 'bank.csv': 'date,amount,currency\n' }, args);
    assert.equal(status, 0);
    assert.match(stdout, /Not due yet +1 +NGN 5,000\.00/);
  });

  test('1 when the input is bad', () => {
    assertRefused(
      run({ ...cleanFiles(), 'orders.csv': 'reference,amount,currency\nORD-1,abc,NGN' }),
      /orders\.csv line 2/,
    );
  });
});

describe('the command', () => {
  test('ends quietly when whatever reads its output stops early', async () => {
    const { folder } = run(cleanFiles());
    const child = spawn(process.execPath, [CLI, ...ALL], { cwd: folder });
    child.stdout.destroy();
    let errors = '';
    child.stderr.on('data', (chunk) => (errors += chunk));
    const [code] = await once(child, 'close');
    assert.equal(errors, '');
    assert.equal(code, 0);
  });

  test('explains itself', () => {
    const { status, stdout } = run({}, ['--help']);
    assert.equal(status, 0);
    for (const flag of [
      '--orders',
      '--transactions',
      '--settlements',
      '--bank',
      '--as-of',
      '--config',
      '--out',
    ]) {
      assert.ok(stdout.includes(flag), flag);
    }
    assert.match(run({}, ['--version']).stdout, /^\d+\.\d+\.\d+\n$/);
  });

  test('says which required settings are missing', () => {
    assertRefused(run({}, []), /--orders.*--transactions.*--settlements.*--as-of/s);
  });

  test('refuses a setting it does not know', () => {
    assertRefused(run(cleanFiles(), [...ALL, '--banks', 'x.csv']), /--banks/);
    assertRefused(run(cleanFiles(), [...ALL, 'extra']), /extra/);
  });

  test('says how many issues it did not show', () => {
    const rows = Array.from({ length: 25 }, (_, i) => `MISSING-${i},1,NGN`);
    const orders = ['reference,amount,currency', 'ORD-1,5000,NGN', ...rows].join('\n');
    const { stdout } = run({ ...cleanFiles(), 'orders.csv': orders });
    assert.equal(stdout.match(/ORDER_PAYMENT_NOT_FOUND/g)!.length, 20);
    assert.match(stdout, /PROBLEMS \(25\)[\s\S]*and 5 more.*--out/);
  });

  test('says when rows of the bank file were left out', () => {
    const bank = `${cleanFiles()['bank.csv']}2026-12-16,POS PURCHASE,-100.00,NGN\n`;
    const { status, stdout } = run({ ...cleanFiles(), 'bank.csv': bank });
    assert.equal(status, 0);
    assert.match(stdout, /bank\.csv: 1 row with no money in was left out/);
  });

  test('works without a bank file, and says the bank was not checked', () => {
    const { status, stdout } = run(
      cleanFiles(),
      ALL.filter((arg) => !/bank/.test(arg)),
    );
    assert.equal(status, 0);
    assert.match(stdout, /Reached settlement +1/);
    assert.doesNotMatch(stdout, /Reached the bank/);
    assert.match(stdout, /bank step was not checked/);
  });

  test('names a file that is missing', () => {
    const { 'bank.csv': _, ...files } = cleanFiles();
    assertRefused(run(files), /bank\.csv.*not found/);
  });
});

describe('input files', () => {
  test('keeps transaction IDs that are too large for a JavaScript number', () => {
    const files = cleanFiles();
    const big = '18446744073709551615';
    files['transactions.json'] = String(files['transactions.json']).replace('1001', big);
    files['settlements.json'] = String(files['settlements.json']).replace('1001', big);
    const { status, read } = run(files, [...ALL, '--out', 'report.csv']);
    assert.equal(status, 0);
    assert.ok(read('report.csv').includes(big));
  });

  test('says how to fix a CSV that is not saved as UTF-8', () => {
    const text = Buffer.from(
      'date,narration,amount,currency\n2026-12-15,Caf\xe9,1.00,NGN\n',
      'latin1',
    );
    assertRefused(run({ ...cleanFiles(), 'bank.csv': text }), /bank\.csv.*UTF-8/);
  });

  test('explains broken JSON, and a raw Paystack answer', () => {
    assertRefused(
      run({ ...cleanFiles(), 'transactions.json': '[{' }),
      /transactions\.json.*not valid JSON/,
    );
    const raw = JSON.stringify({ status: true, data: [], meta: {} });
    assertRefused(
      run({ ...cleanFiles(), 'settlements.json': raw }),
      /settlements\.json must be a list/,
    );
  });
});

describe('the settings file', () => {
  const withConfig = (config: unknown, files: Files = {}) =>
    run({ ...cleanFiles(), ...files, 'config.json': JSON.stringify(config) }, [
      ...ALL,
      '--config',
      'config.json',
    ]);

  test('maps columns and passes on the options', () => {
    const { status, stdout, stderr } = withConfig(
      {
        orders: { columns: { reference: 'Ref', amount: 'Total' }, currency: 'NGN' },
        bank: {
          columns: { date: 'Value Date', amount: 'Credit', narration: 'Details' },
          dateFormat: 'DD-MMM-YYYY',
          currency: 'NGN',
        },
        options: { paystackNarration: 'NOT THERE', holidays: ['2026-12-25'] },
      },
      {
        'orders.csv': 'Ref,Total\nORD-1,5000\n',
        'bank.csv':
          'My statement\nValue Date,Details,Credit\n15-Dec-2026,NIP PAYSTACK,"4,825.00"\n',
      },
    );
    assert.equal(stderr, '');
    assert.equal(status, 2);
    assert.match(stdout, /Only credits with "NOT THERE"/);
  });

  test('refuses anything it does not recognise, so a spelling mistake is not ignored', () => {
    assertRefused(withConfig({ order: {} }), /config\.json.*"order"/);
    assertRefused(withConfig({ orders: { dateformat: 'DD/MM/YYYY' } }), /orders.*"dateformat"/);
    assertRefused(
      withConfig({ bank: { columns: { credit: 'Credit' } } }),
      /bank\.columns.*"credit"/,
    );
    assertRefused(withConfig({ options: { holiday: [] } }), /options\.holiday/);
    assertRefused(withConfig({ bank: { dateFormat: 'dd/mm/yy' } }), /bank\.dateFormat/);
    assertRefused(withConfig({ bank: { currency: 'naira' } }), /bank\.currency/);
    assertRefused(withConfig({ orders: { amountUnit: 'kobo' } }), /orders\.amountUnit/);
    assertRefused(withConfig([]), /config\.json/);
  });
});

describe('the report file', () => {
  function reportRows(files: Files) {
    const result = run(files, [...ALL, '--out', 'report.csv']);
    const [header, ...rows] = parseCsv(result.read('report.csv')).map((row) => row.cells);
    return {
      ...result,
      rows: rows.map((row) => Object.fromEntries(header!.map((name, i) => [name, row[i]]))),
    };
  }

  test('has a row for each order, then a row for anything else that was found', () => {
    const paid = payment(1001, 'ORD-1');
    const stray = payment(1002, 'STRAY', { amount: 100, fees: 0 });
    const { status, rows, stdout } = reportRows({
      ...cleanFiles(),
      'orders.csv': 'reference,amount,currency\nORD-1,5000,NGN\nORD-2,"1,250.50",NGN\n',
      'transactions.json': JSON.stringify([paid, stray] satisfies Transaction[]),
      'settlements.json': JSON.stringify([settlement(501, [paid, stray])] satisfies Settlement[]),
      'bank.csv': 'date,amount,currency\n2026-12-15,"4,826.00",NGN\n',
    });
    assert.equal(status, 2);
    assert.match(stdout, /report\.csv/);
    assert.deepEqual(
      rows.map((row) => [row['order'], row['result'], row['amount'], row['code']]),
      [
        ['ORD-1', 'reached the bank', '5000.00', ''],
        ['ORD-2', 'problem', '1250.50', 'ORDER_PAYMENT_NOT_FOUND'],
        ['', 'problem', '', 'PAYMENT_WITHOUT_ORDER'],
      ],
    );
    assert.equal(rows[0]!['bank_credit'], 'line 2');
    assert.match(rows[1]!['message']!, /ORD-2/);
    assert.match(rows[1]!['next_step']!, /reference/);
  });

  test('cannot be used to run a formula in a spreadsheet', () => {
    const { rows } = reportRows({
      ...cleanFiles(),
      'orders.csv': 'reference,amount,currency\n"=HYPERLINK(""http://example.com"")",1,NGN\n',
    });
    assert.equal(rows[0]!['order'], `'=HYPERLINK("http://example.com")`);
  });

  test('never replaces one of the input files', () => {
    const files = cleanFiles();
    const result = run(files, [...ALL, '--out', './bank.csv']);
    assertRefused(result, /bank\.csv.*input/);
    assert.equal(result.read('bank.csv'), files['bank.csv']);
  });

  test('says so when the file cannot be written', () => {
    const result = run(cleanFiles(), [...ALL, '--out', 'no-such-folder/report.csv']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no-such-folder.*could not be written/s);
  });
});
