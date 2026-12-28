import { DAY_MS, parseDate } from './dates.ts';
import { InputError } from './errors.ts';
import type { Row } from './input.ts';
import { hasContent, isRow } from './input.ts';
import { parseJson } from './json.ts';
import type { Id, Settlement, Transaction } from './types.ts';

/** The parts of a web `Response` this helper uses. The built-in `fetch` already fits. */
export interface PaystackResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

/**
 * Sends one GET request to Paystack and returns the answer, whatever its status. You add the
 * secret key here, so this library never sees it. The path starts with a slash, such as
 * `/settlement?page=1`.
 */
export type PaystackRequest = (path: string) => Promise<PaystackResponse>;

export interface FetchOptions {
  request: PaystackRequest;
  /** The first day your orders cover, as `YYYY-MM-DD`. */
  from: string;
  /** The day you are checking on, as `YYYY-MM-DD`, so that later payouts are included. */
  to: string;
  /** Your time zone. Default 60, which is Nigeria. */
  utcOffsetMinutes?: number;
  /** Replaces the pause before a request is tried again. */
  wait?: (milliseconds: number) => Promise<void>;
}

/** Ready to pass to `reconcile`. */
export interface PaystackData {
  transactions: Transaction[];
  settlements: Settlement[];
}

/** Thrown when any part of the data could not be read. Nothing is returned in that case. */
export class PaystackFetchError extends Error {
  override readonly name = 'PaystackFetchError';
  readonly path: string;
  /** The HTTP status, when Paystack answered. */
  readonly status: number | undefined;

  constructor(path: string, reason: string, details: { status?: number; cause?: unknown } = {}) {
    super(
      `Could not read ${path}: ${reason}. Nothing was returned, because part of the data would give a wrong report.`,
      'cause' in details ? { cause: details.cause } : {},
    );
    this.path = path;
    this.status = details.status;
  }
}

const RECORDS_PER_PAGE = '100';
const MAX_TRIES = 5;
const LONGEST_REQUESTED_WAIT_SECONDS = 120;

/**
 * Reads every payment and settlement in a period, one request at a time. It either returns all
 * of the data or throws. Of each payment it keeps only what the check needs, so customer and
 * card details are dropped.
 *
 * @throws {PaystackFetchError} when a request fails for good, or the answer is incomplete.
 * @throws {InputError} when the dates are not valid.
 */
export async function fetchPaystackData(options: FetchOptions): Promise<PaystackData> {
  const period = readPeriod(options);
  const get = (path: string) => getPage(path, options);
  const payments = new Map<string, Transaction>();

  function keep(path: string, row: Row): Id {
    const payment = keepPaymentFields(row);
    const earlier = payments.get(String(payment.id));
    if (
      earlier &&
      (earlier.amount !== payment.amount ||
        earlier.currency !== payment.currency ||
        earlier.reference !== payment.reference)
    ) {
      throw new PaystackFetchError(path, `payment ${payment.id} has different details than before`);
    }
    // A payment can change while the data is being read, so the newer answer wins.
    payments.set(String(payment.id), payment);
    return payment.id;
  }

  await readByCursor(get, '/transaction', period, keep);

  // Payouts to subaccounts go to other people's banks, so only the main account is read.
  const settlementRows = await readByPage(get, '/settlement', { ...period, subaccount: 'none' });
  const settlements: Settlement[] = [];
  for (const row of settlementRows) {
    const path = `/settlement/${encodeURIComponent(String(row['id']))}/transactions`;
    const inside = await readByPage(get, path, {});
    const transactionIds = inside.map((payment) => keep(path, payment));
    settlements.push({ ...keepSettlementFields(row), transactionIds });
  }

  return { transactions: [...payments.values()], settlements };
}

/** Turns two local dates into the first and last moment between them. */
function readPeriod({ from, to, utcOffsetMinutes = 60 }: FetchOptions): {
  from: string;
  to: string;
} {
  const [first, last] = [parseDate(from), parseDate(to)];
  const problems: string[] = [];
  if (first === undefined) problems.push('from must be a date like 2026-12-01.');
  if (last === undefined) problems.push('to must be a date like 2026-12-31.');
  if (!Number.isInteger(utcOffsetMinutes)) {
    problems.push('utcOffsetMinutes must be minutes from UTC, such as 60 for Nigeria.');
  }
  if (first !== undefined && last !== undefined && first > last) {
    problems.push('from must not be after to.');
  }
  if (first === undefined || last === undefined || problems.length > 0)
    throw new InputError(problems);

  const startOf = (day: number) => day * DAY_MS - utcOffsetMinutes * 60_000;
  return {
    from: new Date(startOf(first)).toISOString(),
    to: new Date(startOf(last + 1) - 1).toISOString(),
  };
}

interface Page {
  path: string;
  rows: Row[];
  meta: Row;
}

type GetPage = (path: string) => Promise<Page>;

const withQuery = (path: string, query: Record<string, string>) =>
  `${path}?${new URLSearchParams(query)}`;

/** Reads a numbered list, and proves from the total Paystack gives that nothing is missing. */
async function readByPage(
  get: GetPage,
  list: string,
  query: Record<string, string>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let page = 1; ; page++) {
    const answer = await get(
      withQuery(list, { ...query, perPage: RECORDS_PER_PAGE, page: String(page) }),
    );
    rows.push(...answer.rows);

    const [total, pageCount] = [
      readCount(answer.meta['total']),
      readCount(answer.meta['pageCount']),
    ];
    if (total === undefined || pageCount === undefined) {
      throw new PaystackFetchError(
        answer.path,
        'the answer does not say how many records there are',
      );
    }
    if (page < pageCount) continue;

    const different = new Set(rows.map((row) => String(row['id']))).size;
    if (rows.length !== total || different !== total) {
      throw new PaystackFetchError(
        answer.path,
        `Paystack has ${total} records but ${different} were read, so the list may have changed. Try again`,
      );
    }
    return rows;
  }
}

/** Reads a list where each answer says where the next one starts. These lists give no total. */
async function readByCursor(
  get: GetPage,
  list: string,
  query: Record<string, string>,
  keep: (path: string, row: Row) => void,
): Promise<void> {
  const used = new Set<string>();
  let count = 0;
  let next: string | undefined;
  do {
    const answer = await get(
      withQuery(list, {
        ...query,
        perPage: RECORDS_PER_PAGE,
        use_cursor: 'true',
        ...(next !== undefined && { next }),
      }),
    );
    for (const row of answer.rows) keep(answer.path, row);
    count += answer.rows.length;

    next = readCursor(answer.meta['next']);
    const total = readCount(answer.meta['total']);
    if (next === undefined && total !== undefined && total !== count) {
      throw new PaystackFetchError(
        answer.path,
        `Paystack has ${total} records but ${count} were read`,
      );
    }
    if (next !== undefined && used.has(next)) {
      throw new PaystackFetchError(answer.path, 'the list repeats and never ends');
    }
    if (next !== undefined) used.add(next);
  } while (next !== undefined);
}

function readCount(value: unknown): number | undefined {
  const count = typeof value === 'string' && value !== '' ? Number(value) : value;
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : undefined;
}

/** Paystack's own examples show the end of a list as null, and as the text "null". */
function readCursor(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' && value !== 'null' ? value : undefined;
}

/** Gets one page, trying again when the problem is likely to pass. */
async function getPage(path: string, { request, wait = pause }: FetchOptions): Promise<Page> {
  for (let tries = 1; ; tries++) {
    let response: PaystackResponse | undefined;
    let text = '';
    let cause: unknown;
    try {
      response = await request(path);
      text = await response.text();
    } catch (error) {
      response = undefined;
      cause = error;
    }

    if (response?.status === 200) return readPage(path, text);

    const canTryAgain = !response || response.status === 429 || response.status >= 500;
    if (!canTryAgain || tries === MAX_TRIES) {
      if (!response)
        throw new PaystackFetchError(path, `no answer after ${tries} tries`, { cause });
      const { status } = response;
      const advice =
        status === 401
          ? '. Check that you are sending your secret key, which starts with "sk_"'
          : '';
      throw new PaystackFetchError(
        path,
        `Paystack answered ${status}${readMessage(text)}${advice}`,
        { status },
      );
    }
    await wait(1000 * (requestedWait(response) ?? 2 ** (tries - 1)));
  }
}

/** The seconds Paystack asks for after too many requests, if it gives a sensible number. */
function requestedWait(response: PaystackResponse | undefined): number | undefined {
  if (response?.status !== 429) return undefined;
  const seconds = Number(response.headers.get('x-ratelimit-reset') ?? NaN);
  return seconds > 0 && seconds <= LONGEST_REQUESTED_WAIT_SECONDS ? seconds : undefined;
}

function pause(milliseconds: number): Promise<void> {
  return new Promise((resolve) => void setTimeout(resolve, milliseconds));
}

function readPage(path: string, text: string): Page {
  const answer = tryParse(text);
  const rows = isRow(answer) && answer['status'] === true ? answer['data'] : undefined;
  if (!isRow(answer) || !Array.isArray(rows) || !rows.every(hasId)) {
    throw new PaystackFetchError(path, `the answer is not a Paystack list${readMessage(text)}`);
  }
  return { path, rows, meta: isRow(answer['meta']) ? answer['meta'] : {} };
}

const hasId = (row: unknown): row is Row =>
  isRow(row) &&
  (typeof row['id'] === 'number' || (typeof row['id'] === 'string' && row['id'] !== ''));

function tryParse(text: string): unknown {
  try {
    return parseJson(text);
  } catch {
    return undefined;
  }
}

/** Paystack explains most failures in a short message, which is worth passing on. */
function readMessage(text: string): string {
  const answer = tryParse(text);
  const message = isRow(answer) ? answer['message'] : undefined;
  return typeof message === 'string' && message !== '' ? ` ("${message.slice(0, 200)}")` : '';
}

// The values are checked by `reconcile`, which reports every bad field at once.

function keepPaymentFields(row: Row): Transaction {
  const isSplit = ['split', 'subaccount', 'fees_split'].some((field) => hasContent(row[field]));
  return {
    ...pick(row, ['id', 'reference', 'status', 'amount', 'fees', 'currency', 'paid_at']),
    // A split names the other account, so only the fact that there is one is kept.
    ...(isSplit && { split: true }),
  } as Transaction;
}

function keepSettlementFields(row: Row): Omit<Settlement, 'transactionIds'> {
  return pick(row, [
    'id',
    'status',
    'currency',
    'total_processed',
    'total_fees',
    'total_amount',
    'effective_amount',
    'deductions',
    'settlement_date',
  ]) as unknown as Omit<Settlement, 'transactionIds'>;
}

function pick(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(fields.map((field) => [field, row[field]]));
}
