import type { Day } from './dates.ts';
import { parseDate, parseDateOrTime, WorkingCalendar } from './dates.ts';
import { InputError } from './errors.ts';
import { Problems } from './problems.ts';
import { compareIds } from './sort.ts';
import type { ReconcileInput } from './types.ts';

// The checked form of the input: IDs are text, dates are day numbers, codes have one spelling.

export interface CheckedOrder {
  reference: string;
  amount: number;
  currency: string;
  paidDay: Day | null;
}

export interface CheckedPayment {
  id: string;
  reference: string;
  status: string;
  amount: number;
  fees: number | null;
  currency: string;
  paidDay: Day | null;
  isSplit: boolean;
}

export interface CheckedSettlement {
  id: string;
  status: string;
  currency: string;
  processed: number;
  fees: number;
  total: number;
  effective: number | null;
  hasDeductions: boolean;
  day: Day;
  paymentIds: string[];
}

export interface CheckedCredit {
  id: string;
  amount: number;
  currency: string;
  day: Day;
  narration: string;
}

export interface CheckedInput {
  asOf: Day;
  asOfText: string;
  orders: CheckedOrder[];
  payments: CheckedPayment[];
  settlements: CheckedSettlement[];
  /** Null when the bank step should not be checked. */
  credits: CheckedCredit[] | null;
  calendar: WorkingCalendar;
  settlementWorkingDays: ReadonlyMap<string, number>;
  bankWindowDays: number;
  /** Null when the user did not say how Paystack credits look. */
  paystackNarration: string | null;
  /** The payment dates the order list covers. Open ended when the user did not say. */
  ordersFrom: Day;
  ordersTo: Day;
  notes: string[];
}

/**
 * Working days from payment to payout, from Paystack's help page "Getting your money",
 * read on 28 December 2026: https://support.paystack.com/en/articles/2125314
 */
const SETTLEMENT_WORKING_DAYS = { NGN: 1, GHS: 1, KES: 2, ZAR: 2, XOF: 3, USD: 2 };

const DEFAULT_BANK_WINDOW_DAYS = 3;
const NIGERIA_UTC_OFFSET_MINUTES = 60;
const MAX_WORKING_DAYS = 365;
const MAX_UTC_OFFSET_MINUTES = 14 * 60;

const OPTION_NAMES = new Set([
  'settlementWorkingDays',
  'bankDateWindowDays',
  'holidays',
  'utcOffsetMinutes',
  'paystackNarration',
  'ordersFrom',
  'ordersTo',
]);

export type Row = Readonly<Record<string, unknown>>;

export const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** True when a value holds something, as opposed to null, zero or an empty value. */
export function hasContent(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '' && Number(value) !== 0;
  if (typeof value === 'object' && value !== null) return Object.keys(value).length > 0;
  return Boolean(value);
}

/** Reads fields from one row. A bad field is recorded, and a stand-in value is returned. */
class RowReader {
  readonly #row: Row;
  readonly #path: string;
  readonly #problems: Problems;

  constructor(row: Row, path: string, problems: Problems) {
    this.#row = row;
    this.#path = path;
    this.#problems = problems;
  }

  problem(field: string, problem: string): void {
    this.#problems.add(`${this.#path}.${field}`, problem);
  }

  #isEmpty(field: string): boolean {
    return this.#row[field] === undefined || this.#row[field] === null;
  }

  text(field: string): string {
    const value = this.#row[field];
    if (typeof value === 'string' && value.trim() !== '') return value;
    this.problem(field, 'must be text and cannot be blank');
    return '';
  }

  optionalText(field: string): string {
    if (this.#isEmpty(field)) return '';
    const value = this.#row[field];
    if (typeof value === 'string') return value;
    this.problem(field, 'must be text');
    return '';
  }

  id(field: string): string {
    return this.#id(field, this.#row[field]);
  }

  ids(field: string): string[] {
    const values = this.#row[field];
    if (!Array.isArray(values)) {
      this.problem(field, 'must be a list of transaction IDs');
      return [];
    }
    const ids = values.map((value: unknown, index) => this.#id(`${field}[${index}]`, value));
    return [...new Set(ids)].sort(compareIds);
  }

  #id(field: string, value: unknown): string {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
    if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
    this.problem(
      field,
      typeof value === 'number' && Number.isInteger(value)
        ? 'is too large to be held exactly as a number, so it may be wrong. Pass it as text'
        : 'must be an ID',
    );
    return '';
  }

  currency(): string {
    const value = this.#row['currency'];
    if (typeof value === 'string' && /^[a-z]{3}$/i.test(value)) return value.toUpperCase();
    this.problem('currency', 'must be a three-letter code such as NGN');
    return '';
  }

  /** A whole number of subunits. */
  amount(field: string, minimum: number): number {
    const value = this.#row[field];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum) return value;
    this.problem(
      field,
      `must be a whole number in the currency subunit, such as kobo${minimum > 0 ? ', and more than zero' : ''}`,
    );
    return 0;
  }

  optionalAmount(field: string, minimum: number): number | null {
    return this.#isEmpty(field) ? null : this.amount(field, minimum);
  }

  day(field: string, utcOffsetMinutes: number): Day {
    const day = parseDateOrTime(this.#row[field], utcOffsetMinutes);
    if (typeof day === 'number') return day;
    this.problem(field, day);
    return 0;
  }

  optionalDay(field: string, utcOffsetMinutes: number): Day | null {
    return this.#isEmpty(field) ? null : this.day(field, utcOffsetMinutes);
  }

  hasContent(field: string): boolean {
    return hasContent(this.#row[field]);
  }
}

/** Checks everything before any of it is used. Throws an `InputError` that lists what is wrong. */
export function checkInput(input: ReconcileInput): CheckedInput {
  const problems = new Problems();
  const notes: string[] = [];
  const root: unknown = input;
  if (!isRow(root)) throw new InputError(['The input must be an object.']);

  const options = readOptions(root['options'], problems);
  const offset = options.utcOffsetMinutes;

  const asOf = parseDate(root['asOf']);
  if (asOf === undefined) problems.add('asOf', 'must be a date like 2026-12-31');

  function readList<T>(name: string, read: (row: RowReader) => T): T[] {
    const rows = (root as Row)[name];
    if (!Array.isArray(rows)) {
      problems.add(name, 'must be a list');
      return [];
    }
    return rows.flatMap((row: unknown, index) => {
      const path = `${name}[${index}]`;
      if (isRow(row)) return [read(new RowReader(row, path, problems))];
      problems.add(path, 'must be a record');
      return [];
    });
  }

  /** Counts identical repeats once. Two different versions of one record cannot be trusted. */
  function withoutRepeats<T extends { id: string }>(name: string, items: T[]): T[] {
    const byId = new Map<string, T>();
    let repeats = 0;
    for (const item of items) {
      const earlier = byId.get(item.id);
      if (item.id === '' || !earlier) {
        byId.set(item.id, item);
      } else if (JSON.stringify(earlier) === JSON.stringify(item)) {
        repeats++;
      } else {
        problems.add(name, `has ID ${item.id} more than once, with different details`);
      }
    }
    if (repeats > 0) {
      notes.push(
        `${name}: ${repeats} repeated ${repeats === 1 ? 'row was' : 'rows were'} identical, and counted once.`,
      );
    }
    return [...byId.values()];
  }

  const orders = readList(
    'orders',
    (row): CheckedOrder => ({
      reference: row.text('reference'),
      amount: row.amount('amount', 0),
      currency: row.currency(),
      paidDay: row.optionalDay('paidAt', offset),
    }),
  );

  const payments = readList('transactions', (row): CheckedPayment => {
    const status = row.text('status').trim().toLowerCase();
    const paidDay = row.optionalDay('paid_at', offset);
    if (status === 'success' && paidDay === null) {
      row.problem('paid_at', 'is needed for a successful payment');
    }
    return {
      id: row.id('id'),
      reference: row.text('reference'),
      status,
      amount: row.amount('amount', 0),
      fees: row.optionalAmount('fees', 0),
      currency: row.currency(),
      paidDay,
      isSplit:
        row.hasContent('subaccount') || row.hasContent('split') || row.hasContent('fees_split'),
    };
  });

  const settlements = readList(
    'settlements',
    (row): CheckedSettlement => ({
      id: row.id('id'),
      status: row.text('status').trim().toLowerCase(),
      currency: row.currency(),
      processed: row.amount('total_processed', 0),
      fees: row.amount('total_fees', 0),
      // Deductions could take a payout below zero, so these two may be negative.
      total: row.amount('total_amount', -Infinity),
      effective: row.optionalAmount('effective_amount', -Infinity),
      hasDeductions: row.hasContent('deductions'),
      day: row.day('settlement_date', offset),
      paymentIds: row.ids('transactionIds'),
    }),
  );

  const credits =
    root['bankCredits'] === undefined
      ? null
      : readList(
          'bankCredits',
          (row): CheckedCredit => ({
            id: row.id('id'),
            amount: row.amount('amount', 1),
            currency: row.currency(),
            day: row.day('date', offset),
            narration: row.optionalText('narration').toLowerCase(),
          }),
        );

  const checked: CheckedInput = {
    asOf: asOf ?? 0,
    asOfText: String(root['asOf']),
    orders,
    payments: withoutRepeats('transactions', payments),
    settlements: withoutRepeats('settlements', settlements),
    credits: credits && withoutRepeats('bankCredits', credits),
    calendar: new WorkingCalendar(options.holidays),
    settlementWorkingDays: options.settlementWorkingDays,
    bankWindowDays: options.bankWindowDays,
    paystackNarration: options.paystackNarration,
    ordersFrom: options.ordersFrom,
    ordersTo: options.ordersTo,
    notes,
  };

  const unknownCurrencies = new Set(
    checked.payments
      .filter((p) => p.status === 'success' && !options.settlementWorkingDays.has(p.currency))
      .map((p) => p.currency)
      .filter((currency) => currency !== ''),
  );
  for (const currency of [...unknownCurrencies].sort()) {
    problems.add(
      'options.settlementWorkingDays',
      `needs an entry for ${currency}, saying how many working days its payouts take`,
    );
  }

  problems.throwIfAny();
  return checked;
}

interface CheckedOptions {
  settlementWorkingDays: Map<string, number>;
  bankWindowDays: number;
  holidays: Set<Day>;
  utcOffsetMinutes: number;
  paystackNarration: string | null;
  ordersFrom: Day;
  ordersTo: Day;
}

function readOptions(value: unknown, problems: Problems): CheckedOptions {
  const checked: CheckedOptions = {
    settlementWorkingDays: new Map(Object.entries(SETTLEMENT_WORKING_DAYS)),
    bankWindowDays: DEFAULT_BANK_WINDOW_DAYS,
    holidays: new Set(),
    utcOffsetMinutes: NIGERIA_UTC_OFFSET_MINUTES,
    paystackNarration: null,
    ordersFrom: -Infinity,
    ordersTo: Infinity,
  };
  if (value === undefined) return checked;
  if (!isRow(value)) {
    problems.add('options', 'must be an object');
    return checked;
  }

  for (const name of Object.keys(value)) {
    if (!OPTION_NAMES.has(name)) problems.add(`options.${name}`, 'is not an option');
  }

  const isWorkingDays = (days: unknown): days is number =>
    typeof days === 'number' && Number.isInteger(days) && days >= 0 && days <= MAX_WORKING_DAYS;
  const workingDaysRule = `must be a whole number from 0 to ${MAX_WORKING_DAYS}`;

  const {
    settlementWorkingDays,
    bankDateWindowDays,
    holidays,
    utcOffsetMinutes,
    paystackNarration,
  } = value;

  if (settlementWorkingDays !== undefined) {
    if (!isRow(settlementWorkingDays)) {
      problems.add('options.settlementWorkingDays', 'must be an object such as { "NGN": 1 }');
    } else {
      for (const [currency, days] of Object.entries(settlementWorkingDays)) {
        const path = `options.settlementWorkingDays.${currency}`;
        if (!/^[a-z]{3}$/i.test(currency))
          problems.add(path, 'must be a three-letter currency code');
        else if (!isWorkingDays(days)) problems.add(path, workingDaysRule);
        else checked.settlementWorkingDays.set(currency.toUpperCase(), days);
      }
    }
  }

  if (bankDateWindowDays !== undefined) {
    if (isWorkingDays(bankDateWindowDays)) checked.bankWindowDays = bankDateWindowDays;
    else problems.add('options.bankDateWindowDays', workingDaysRule);
  }

  if (holidays !== undefined) {
    if (!Array.isArray(holidays)) {
      problems.add('options.holidays', 'must be a list of dates');
    } else {
      holidays.forEach((holiday: unknown, index) => {
        const day = parseDate(holiday);
        if (day === undefined) {
          problems.add(`options.holidays[${index}]`, 'must be a date like 2026-12-25');
        } else {
          checked.holidays.add(day);
        }
      });
    }
  }

  if (utcOffsetMinutes !== undefined) {
    if (
      typeof utcOffsetMinutes === 'number' &&
      Number.isInteger(utcOffsetMinutes) &&
      Math.abs(utcOffsetMinutes) <= MAX_UTC_OFFSET_MINUTES
    ) {
      checked.utcOffsetMinutes = utcOffsetMinutes;
    } else {
      problems.add('options.utcOffsetMinutes', 'must be minutes from UTC, such as 60 for Nigeria');
    }
  }

  if (paystackNarration !== undefined) {
    if (typeof paystackNarration === 'string' && paystackNarration.trim() !== '') {
      checked.paystackNarration = paystackNarration.trim();
    } else {
      problems.add('options.paystackNarration', 'must be text and cannot be blank');
    }
  }

  for (const name of ['ordersFrom', 'ordersTo'] as const) {
    if (value[name] === undefined) continue;
    const day = parseDate(value[name]);
    if (day === undefined) problems.add(`options.${name}`, 'must be a date like 2026-12-01');
    else checked[name] = day;
  }
  if (checked.ordersFrom > checked.ordersTo) {
    problems.add('options.ordersFrom', 'must not be after options.ordersTo');
  }

  return checked;
}
