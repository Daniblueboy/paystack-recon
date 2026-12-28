#!/usr/bin/env node
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { parseDate } from './dates.ts';
import { InputError } from './errors.ts';
import { readBankCredits, readOrders } from './files.ts';
import { parseJson } from './json.ts';
import { reconcile } from './reconcile.ts';
import { reportToCsv, reportToText } from './report.ts';
import { checkSettings } from './settings.ts';
import type { Settlement, Transaction } from './types.ts';

const HELP = `Checks that every order you sold reached your bank account through Paystack.
Everything runs on this computer. Nothing is sent anywhere.

Usage:
  paystack-recon --orders orders.csv --transactions transactions.json
                 --settlements settlements.json --bank bank.csv
                 --as-of 2026-12-28 --out report.csv

  --orders        CSV of the orders your records say were paid through Paystack
  --transactions  JSON list of Paystack payments
  --settlements   JSON list of Paystack settlements, each with its "transactionIds"
  --bank          CSV of your bank statement. Leave it out to stop at settlement
  --as-of         The date to check for, as YYYY-MM-DD
  --config        JSON file with your column names, date formats and options
  --out           Where to save the full report, as CSV. An older report is replaced
  --help          Show this text
  --version       Show the version

Exit codes: 0 no problems, 2 something needs attention, 1 the check could not run.
`;

const OPTIONS = {
  orders: { type: 'string' },
  transactions: { type: 'string' },
  settlements: { type: 'string' },
  bank: { type: 'string' },
  'as-of': { type: 'string' },
  config: { type: 'string' },
  out: { type: 'string' },
  help: { type: 'boolean' },
  version: { type: 'boolean' },
} as const;

const EXIT_CLEAN = 0;
const EXIT_BAD_INPUT = 1;
const EXIT_ISSUES_FOUND = 2;

function main(): number {
  const args = readArguments();
  if (args.help) {
    process.stdout.write(HELP);
    return EXIT_CLEAN;
  }
  if (args.version) {
    const about = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    process.stdout.write(`${(JSON.parse(about) as { version: string }).version}\n`);
    return EXIT_CLEAN;
  }

  const { orders, transactions, settlements, bank, 'as-of': asOf, config, out } = args;
  const required = { orders, transactions, settlements, 'as-of': asOf };
  const missing = Object.entries(required).filter(([, value]) => !value);
  if (!orders || !transactions || !settlements || !asOf) {
    throw new InputError(missing.map(([name]) => `--${name} is needed.`));
  }
  if (parseDate(asOf) === undefined) {
    throw new InputError([`--as-of must be a date like 2026-12-31, not "${asOf}".`]);
  }
  if (out !== undefined)
    refuseToReplaceInput(out, [orders, transactions, settlements, bank, config]);

  const settings = checkSettings(
    config === undefined ? {} : readJson(config),
    config ?? 'settings',
  );
  const orderList = readOrders(readText(orders), orders, settings.orders);
  const statement =
    bank === undefined ? undefined : readBankCredits(readText(bank), bank, settings.bank);
  const report = reconcile({
    orders: orderList,
    // The core checks every field of these two.
    transactions: readJsonList(transactions) as Transaction[],
    settlements: readJsonList(settlements) as Settlement[],
    ...(statement && { bankCredits: statement.credits }),
    asOf,
    options: settings.options,
  });
  report.notes.push(...(statement?.notes ?? []));

  process.stdout.write(reportToText(report));
  if (out !== undefined) {
    save(out, reportToCsv(report));
    process.stdout.write(`\nThe full report is in ${out}\n`);
  }
  const { problem, review } = report.summary.issues;
  return problem + review > 0 ? EXIT_ISSUES_FOUND : EXIT_CLEAN;
}

function readArguments() {
  try {
    return parseArgs({ options: OPTIONS }).values;
  } catch (error) {
    throw new InputError([
      `${(error as Error).message}. Run paystack-recon --help to see what it takes.`,
    ]);
  }
}

/** Follows links and spelling differences, so that one file under two names is recognised. */
function realPath(file: string): string | undefined {
  try {
    return realpathSync.native(file);
  } catch {
    return undefined;
  }
}

function refuseToReplaceInput(out: string, inputs: readonly (string | undefined)[]): void {
  const target = realPath(out);
  if (target === undefined) return;
  if (inputs.some((input) => input !== undefined && realPath(input) === target)) {
    throw new InputError([`--out ${out} is one of the input files. Choose another name.`]);
  }
}

function readText(file: string): string {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(file);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw new InputError([
      code === 'ENOENT' ? `${file} was not found.` : `${file} could not be read (${code}).`,
    ]);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new InputError([
      `${file} is not saved as UTF-8 text. In Excel, save it as "CSV UTF-8 (Comma delimited)".`,
    ]);
  }
}

function readJson(file: string): unknown {
  const text = readText(file);
  try {
    return parseJson(text);
  } catch {
    throw new InputError([`${file} is not valid JSON.`]);
  }
}

function readJsonList(file: string): unknown[] {
  const value = readJson(file);
  if (Array.isArray(value)) return value;
  throw new InputError([
    `${file} must be a list in [ ]. A raw answer from Paystack will not work, because it can be one page of many. Use the fetch helper to save every page.`,
  ]);
}

function save(file: string, text: string): void {
  try {
    writeFileSync(file, text);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw new InputError([
      `${file} could not be written (${code}). Check the folder, and close the file if it is open.`,
    ]);
  }
}

// Something like `head` can stop reading early. The report itself is still finished.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
});

try {
  process.exitCode = main();
} catch (error) {
  if (!(error instanceof InputError)) throw error;
  process.stderr.write(`The check could not be finished:\n- ${error.problems.join('\n- ')}\n`);
  process.exitCode = EXIT_BAD_INPUT;
}
