import type { CsvRow } from './csv.ts';
import { parseCsv } from './csv.ts';
import { InputError } from './errors.ts';
import { dateReader, parseMoney } from './formats.ts';
import { listInWords } from './issues.ts';
import { Problems } from './problems.ts';
import type { BankCredit, Order } from './types.ts';

/** How to read one CSV file. Everything is optional when the file uses the standard columns. */
export interface FileSettings {
  /** The name of the column that holds each field, where it is not the standard name. */
  columns?: Readonly<Record<string, string>>;
  /** Such as `DD/MM/YYYY`. Without it, only `YYYY-MM-DD` is accepted. */
  dateFormat?: string;
  /** For a file with no currency column. */
  currency?: string;
  /** `subunit` when the amounts are already in kobo. */
  amountUnit?: 'main' | 'subunit';
}

/** The fields each file can have, with their standard column names. */
export const ORDER_COLUMNS = {
  reference: 'reference',
  amount: 'amount',
  currency: 'currency',
  paidAt: 'paid_at',
};
export const BANK_COLUMNS = {
  date: 'date',
  amount: 'amount',
  currency: 'currency',
  narration: 'narration',
};

const STANDARD_DATE_FORMAT = 'YYYY-MM-DD';

export function readOrders(text: string, file: string, settings: FileSettings): Order[] {
  const table = readTable(text, file, ORDER_COLUMNS, ['reference', 'amount'], settings);
  // With nothing to check, the report would say that no problems were found.
  if (table.isEmpty) throw new InputError([`${file} has no orders below its header.`]);
  const orders = table.rows.map((row): Order => {
    const reference = row.cell('reference');
    if (reference === '') {
      row.problem('has no reference. Leave out orders that were not paid through Paystack');
    }
    const currency = row.currency();
    const amount = row.amount(currency);
    if (amount !== undefined && amount < 0) row.unclearAmount();
    const paidAt = row.cell('paidAt') === '' ? undefined : row.date('paidAt');
    return { reference, amount: amount ?? 0, currency, ...(paidAt !== undefined && { paidAt }) };
  });
  table.problems.throwIfAny();
  return orders;
}

/** Reads money that came in. Rows for money that went out are left out, and counted in a note. */
export function readBankCredits(
  text: string,
  file: string,
  settings: FileSettings,
): { credits: BankCredit[]; notes: string[] } {
  const table = readTable(text, file, BANK_COLUMNS, ['date', 'amount'], settings);
  const credits: BankCredit[] = [];
  let leftOut = 0;
  for (const row of table.rows) {
    // Banks leave the credit column blank, or put a dash in it, when money went out.
    const isBlank = /^-*$/.test(row.cell('amount'));
    const currency = isBlank ? '' : row.currency();
    const amount = isBlank ? 0 : row.amount(currency);
    if (amount === undefined) continue;
    if (amount <= 0) {
      leftOut++;
      continue;
    }
    // Bank references are often blank or repeated, so the line number is the ID.
    credits.push({
      id: `line ${row.line}`,
      amount,
      currency,
      date: row.date('date') ?? '',
      narration: row.cell('narration'),
    });
  }
  table.problems.throwIfAny();
  const rows = leftOut === 1 ? 'row with no money in was' : 'rows with no money in were';
  return { credits, notes: leftOut === 0 ? [] : [`${file}: ${leftOut} ${rows} left out.`] };
}

type Field = string;

const normalise = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const quote = (names: readonly string[]) =>
  listInWords(
    names.map((name) => `"${name}"`),
    Infinity,
  );

/** Finds the header, then gives each row below it a way to read its fields by name. */
function readTable(
  text: string,
  file: string,
  standardColumns: Readonly<Record<Field, string>>,
  alwaysNeeded: readonly Field[],
  settings: FileSettings,
): { rows: TableRow[]; isEmpty: boolean; problems: Problems } {
  const lines = parseFile(text, file);
  if (lines.length === 0) throw new InputError([`${file} is empty.`]);

  const named = settings.columns ?? {};
  const columns = new Map(Object.entries({ ...standardColumns, ...named }));
  const needed = new Set([...alwaysNeeded, ...Object.keys(named)]);
  if (settings.currency === undefined) needed.add('currency');
  const neededNames = [...needed].map((field) => columns.get(field)!);

  const missingFrom = (row: CsvRow) => {
    const found = new Set(row.cells.map(normalise));
    return neededNames.filter((name) => !found.has(normalise(name)));
  };
  // Statements often start with account details, so the header may not be the first row.
  const headerIndex = lines.findIndex((row) => missingFrom(row).length === 0);
  if (headerIndex === -1) throw new InputError([describeMissing(file, lines, missingFrom)]);

  const header = lines[headerIndex]!;
  const positions = new Map<Field, number>();
  for (const [field, name] of columns) {
    const matches = header.cells.flatMap((cell, i) =>
      normalise(cell) === normalise(name) ? [i] : [],
    );
    if (matches.length > 1)
      throw new InputError([`${file} has more than one column named "${name}".`]);
    if (matches.length === 1) positions.set(field, matches[0]!);
  }

  const problems = new Problems();
  const width = countCells(header);
  const rows: TableRow[] = [];
  for (const line of lines.slice(headerIndex + 1)) {
    const row = new TableRow(line, file, positions, settings, problems);
    // An amount such as 1,250.50 without quote marks becomes two cells, and would be read as 1.
    if (countCells(line) > width) {
      row.problem(
        `has ${countCells(line)} cells, but the header has ${width}. A value with a comma in it needs quote marks`,
      );
    } else {
      rows.push(row);
    }
  }
  return { rows, isEmpty: headerIndex === lines.length - 1, problems };
}

function parseFile(text: string, file: string): CsvRow[] {
  try {
    return parseCsv(text);
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    throw new InputError(error.problems.map((problem) => `${file}: ${problem}`));
  }
}

/** The number of cells, without the empty ones that spreadsheets add at the end. */
const countCells = (row: CsvRow) => row.cells.findLastIndex((cell) => cell.trim() !== '') + 1;

function describeMissing(
  file: string,
  lines: readonly CsvRow[],
  missingFrom: (row: CsvRow) => string[],
): string {
  const filled = (row: CsvRow) => row.cells.filter((cell) => cell.trim() !== '');
  const [closest] = [...lines].sort(
    (a, b) => missingFrom(a).length - missingFrom(b).length || filled(b).length - filled(a).length,
  );
  const missing = missingFrom(closest!);
  const hint = missing.includes('currency') ? ', or set its "currency"' : '';
  return `${file} has no column named ${quote(missing)}. The closest row is line ${closest!.line}: ${filled(closest!).join(', ')}. Name the right columns in the settings file${hint}.`;
}

/** One row of a CSV file. A bad cell is recorded as a problem, with its line number. */
class TableRow {
  readonly line: number;
  readonly #cells: readonly string[];
  readonly #file: string;
  readonly #positions: ReadonlyMap<Field, number>;
  readonly #settings: FileSettings;
  readonly #problems: Problems;

  constructor(
    row: CsvRow,
    file: string,
    positions: ReadonlyMap<Field, number>,
    settings: FileSettings,
    problems: Problems,
  ) {
    this.line = row.line;
    this.#cells = row.cells;
    this.#file = file;
    this.#positions = positions;
    this.#settings = settings;
    this.#problems = problems;
  }

  problem(problem: string): void {
    this.#problems.add(`${this.#file} line ${this.line}`, problem);
  }

  /** The text in a cell, or blank when the file has no such column. */
  cell(field: Field): string {
    const position = this.#positions.get(field);
    return position === undefined ? '' : (this.#cells[position] ?? '').trim();
  }

  currency(): string {
    const text = this.cell('currency') || (this.#settings.currency ?? '');
    if (/^[a-z]{3}$/i.test(text)) return text.toUpperCase();
    this.problem(
      text === ''
        ? 'has no currency'
        : `has the currency "${text}", which should be a three-letter code such as NGN`,
    );
    return '';
  }

  amount(currency: string): number | undefined {
    const text = this.cell('amount');
    const isSubunit = this.#settings.amountUnit === 'subunit';
    const amount = isSubunit ? readWholeNumber(text) : parseMoney(text, currency);
    if (amount === undefined) this.unclearAmount();
    return amount;
  }

  unclearAmount(): void {
    const text = this.cell('amount');
    this.problem(text === '' ? 'has no amount' : `has the amount "${text}", which is not clear`);
  }

  date(field: Field): string | undefined {
    const text = this.cell(field);
    const format = this.#settings.dateFormat ?? STANDARD_DATE_FORMAT;
    const date = dateReader(format)?.(text);
    if (date !== undefined) return date;
    this.problem(
      text === ''
        ? 'has no date'
        : `has the date "${text}", which does not fit ${format}. Set "dateFormat" in the settings file, such as DD/MM/YYYY`,
    );
    return undefined;
  }
}

function readWholeNumber(text: string): number | undefined {
  const value = /^-?\d+$/.test(text) ? Number(text) : NaN;
  return Number.isSafeInteger(value) ? value : undefined;
}
