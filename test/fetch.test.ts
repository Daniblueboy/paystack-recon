import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import type { FetchOptions, PaystackRequest } from '../src/fetch.ts';
import { fetchPaystackData, PaystackFetchError } from '../src/fetch.ts';
import type { Transaction } from '../src/index.ts';
import { InputError, reconcile } from '../src/index.ts';
import { credit, LONG_AFTER, order, payment, settlement } from './helpers.ts';

type Row = Record<string, unknown>;

/** What Paystack sends for a payment, with the personal details this tool must not keep. */
function asSent(paid: Transaction): Row {
  return {
    ...paid,
    domain: 'live',
    ip_address: '192.0.2.10',
    customer: { email: 'ada@example.com', phone: '08000000000' },
    authorization: { last4: '4081', account_name: 'Ada Example' },
    metadata: { address: '1 Example Street' },
    split: {},
    subaccount: {},
    fees_split: null,
  };
}

interface FakeAccount {
  payments: Row[];
  settlements: { row: Row; payments: Row[] }[];
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });

/** Answers the three list endpoints the way Paystack documents them. */
function fakePaystack(account: FakeAccount): { request: PaystackRequest; paths: string[] } {
  const paths: string[] = [];
  const byPage = (rows: Row[], query: URLSearchParams) => {
    const [page, perPage] = [Number(query.get('page')), Number(query.get('perPage'))];
    const data = rows.slice((page - 1) * perPage, page * perPage);
    const pageCount = Math.ceil(rows.length / perPage);
    return json({ status: true, data, meta: { total: rows.length, perPage, page, pageCount } });
  };
  const request: PaystackRequest = async (path) => {
    paths.push(path);
    const { pathname, searchParams: query } = new URL(path, 'https://paystack.test');
    if (pathname === '/transaction') {
      assert.equal(query.get('use_cursor'), 'true');
      const start = Number(query.get('next')?.replace('cursor-', '') ?? 0);
      const end = start + Number(query.get('perPage'));
      const next = end < account.payments.length ? `cursor-${end}` : null;
      return json({ status: true, data: account.payments.slice(start, end), meta: { next } });
    }
    if (pathname === '/settlement')
      return byPage(
        account.settlements.map((s) => s.row),
        query,
      );
    const id = /^\/settlement\/([^/]+)\/transactions$/.exec(pathname)?.[1];
    const found = account.settlements.find((s) => String(s.row['id']) === id);
    return found
      ? byPage(found.payments, query)
      : json({ status: false, message: 'Not found' }, 404);
  };
  return { request, paths };
}

function settled(id: string, payments: Transaction[]): FakeAccount['settlements'][number] {
  const { transactionIds: _, ...row } = settlement(id, payments);
  return { row: { ...row, domain: 'live', integration: 100_001 }, payments: payments.map(asSent) };
}

function smallAccount(): FakeAccount {
  const paid = payment(1001, 'ORD-1');
  return { payments: [asSent(paid)], settlements: [settled('501', [paid])] };
}

/** Runs without real waiting, and records how long each wait would have been, in seconds. */
function run(request: PaystackRequest, extra: Partial<FetchOptions> = {}) {
  const waits: number[] = [];
  const result = fetchPaystackData({
    request,
    from: '2026-12-01',
    to: LONG_AFTER,
    wait: async (milliseconds) => void waits.push(milliseconds / 1000),
    ...extra,
  });
  return { result, waits };
}

/** Lets a test replace the answer to some requests. */
function interrupted(
  { request }: { request: PaystackRequest },
  replace: (path: string, count: number) => Response | Error | undefined,
): PaystackRequest {
  const counts = new Map<string, number>();
  return async (path) => {
    const count = (counts.get(path) ?? 0) + 1;
    counts.set(path, count);
    const answer = replace(path, count);
    if (answer instanceof Error) throw answer;
    return answer ?? request(path);
  };
}

async function failure(result: Promise<unknown>): Promise<PaystackFetchError> {
  const error = await result.then(
    () => assert.fail('should have failed'),
    (e: unknown) => e,
  );
  assert.ok(error instanceof PaystackFetchError, String(error));
  return error;
}

describe('reading every page', () => {
  test('gives data that goes straight into the check', async () => {
    const payments = Array.from({ length: 450 }, (_, i) => payment(1000 + i, `ORD-${i}`));
    const groups = Array.from({ length: 230 }, (_, i) => payments.slice(i, i + 1));
    groups[0] = [payments[0]!, ...payments.slice(230)];
    const paystack = fakePaystack({
      payments: payments.map(asSent),
      settlements: groups.map((group, i) => settled(String(500 + i), group)),
    });
    const data = await run(paystack.request).result;
    assert.equal(data.transactions.length, 450);
    assert.equal(data.settlements.length, 230);
    assert.equal(data.settlements.find((s) => s.id === '500')!.transactionIds.length, 221);

    const report = reconcile({
      orders: payments.map((p) => order(p.reference)),
      ...data,
      asOf: LONG_AFTER,
    });
    assert.equal(report.complete.length, 450);
    assert.deepEqual(report.issues, []);
  });

  test('asks for the whole of both days in Nigerian time, and only the main account', async () => {
    const paystack = fakePaystack(smallAccount());
    await run(paystack.request).result;
    const asked = paystack.paths.map((path) => new URL(path, 'https://paystack.test'));
    assert.deepEqual(
      asked.map((url) => url.pathname),
      ['/transaction', '/settlement', '/settlement/501/transactions'],
    );
    for (const { searchParams } of asked.slice(0, 2)) {
      assert.equal(searchParams.get('from'), '2026-11-30T23:00:00.000Z');
      assert.equal(searchParams.get('to'), '2026-12-28T22:59:59.999Z');
    }
    assert.equal(asked[1]!.searchParams.get('subaccount'), 'none');
  });

  test('includes a payment from before the period that was paid out inside it', async () => {
    const [early, inside] = [payment(1001, 'ORD-1'), payment(1002, 'ORD-2')];
    const paystack = fakePaystack({
      payments: [asSent(inside)],
      settlements: [settled('501', [early, inside])],
    });
    const { transactions } = await run(paystack.request).result;
    assert.deepEqual(transactions.map((t) => t.id).sort(), [1001, 1002]);
  });

  test('works with no payments and no settlements', async () => {
    const { request } = fakePaystack({ payments: [], settlements: [] });
    assert.deepEqual(await run(request).result, { transactions: [], settlements: [] });
  });

  test('treats the text "null" as the end of the list', async () => {
    const request = interrupted(fakePaystack(smallAccount()), (path) =>
      path.startsWith('/transaction')
        ? json({ status: true, data: smallAccount().payments, meta: { next: 'null' } })
        : undefined,
    );
    assert.equal((await run(request).result).transactions.length, 1);
  });

  test('works with the built-in fetch over a real connection, and keeps large IDs exact', async (t) => {
    const big = '18446744073709551615';
    const server = createServer((incoming, outgoing) => {
      const row = JSON.stringify(asSent(payment('BIG', 'ORD-1'))).replace('"BIG"', big);
      const { transactionIds: _, ...paidOut } = settlement(501, [payment(1, 'ORD-1')]);
      const data = incoming.url!.startsWith('/settlement?') ? JSON.stringify(paidOut) : row;
      outgoing.end(`{"status":true,"data":[${data}],"meta":{"total":1,"pageCount":1,"next":null}}`);
    });
    await new Promise<void>((ready) => void server.listen(0, '127.0.0.1', ready));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const data = await run((path) => fetch(base + path)).result;
    assert.equal(data.transactions[0]!.id, big);
    assert.deepEqual(data.settlements[0]!.transactionIds, [big]);
    const report = reconcile({
      orders: [order('ORD-1')],
      ...data,
      bankCredits: [credit('B1', 482_500)],
      asOf: LONG_AFTER,
    });
    assert.equal(report.complete[0]!.transactionId, big);
  });
});

describe('what is kept', () => {
  test('drops customer, card and address details', async () => {
    const data = await run(fakePaystack(smallAccount()).request).result;
    assert.deepEqual(data.transactions, [
      {
        id: 1001,
        reference: 'ORD-1',
        status: 'success',
        amount: 500_000,
        fees: 17_500,
        currency: 'NGN',
        paid_at: '2026-12-14T10:00:00.000Z',
      },
    ]);
    assert.doesNotMatch(JSON.stringify(data), /example|4081|0800|192\.0/i);
  });

  test('keeps the fact that a payment was split, but not whose account it went to', async () => {
    const account = smallAccount();
    const details = { subaccount: { account_number: '0000000000', business_name: 'Example' } };
    account.payments = account.payments.map((row) => ({ ...row, ...details }));
    account.settlements[0]!.payments = account.payments;
    const data = await run(fakePaystack(account).request).result;
    assert.equal(data.transactions[0]!.split, true);
    assert.doesNotMatch(JSON.stringify(data), /0000000000|Example/);
  });

  test('uses the newer status when a payment changes during the read', async () => {
    const account = smallAccount();
    account.settlements[0]!.payments = [{ ...account.payments[0]!, status: 'reversed' }];
    const { transactions } = await run(fakePaystack(account).request).result;
    assert.deepEqual(
      transactions.map((t) => t.status),
      ['reversed'],
    );
  });
});

describe('trying again', () => {
  const page = (path: string) => path.startsWith('/settlement?');

  test('waits for as long as Paystack asks after too many requests', async () => {
    const request = interrupted(fakePaystack(smallAccount()), (path, count) =>
      page(path) && count === 1 ? json({}, 429, { 'x-ratelimit-reset': '37' }) : undefined,
    );
    const { result, waits } = run(request);
    assert.equal((await result).settlements.length, 1);
    assert.deepEqual(waits, [37]);
  });

  test('does not wait for hours when the time asked for makes no sense', async () => {
    for (const reset of ['1766950000', '-5', 'soon', '']) {
      const request = interrupted(fakePaystack(smallAccount()), (path, count) =>
        page(path) && count === 1 ? json({}, 429, { 'x-ratelimit-reset': reset }) : undefined,
      );
      const { result, waits } = run(request);
      await result;
      assert.deepEqual(waits, [1], reset);
    }
  });

  test('waits longer each time after a server error or a lost connection', async () => {
    const answers = [json({}, 500), new Error('socket closed'), json({}, 503), json({}, 429)];
    const request = interrupted(fakePaystack(smallAccount()), (path, count) =>
      page(path) ? answers[count - 1] : undefined,
    );
    const { result, waits } = run(request);
    assert.equal((await result).settlements.length, 1);
    assert.deepEqual(waits, [1, 2, 4, 8]);
  });

  test('tries again when the connection drops halfway through an answer', async () => {
    const cut = { ...json({}), status: 200, headers: new Headers() };
    let tries = 0;
    const { request } = fakePaystack(smallAccount());
    const { result } = run(async (path) => {
      if (!page(path) || ++tries > 1) return request(path);
      return { ...cut, text: () => Promise.reject(new Error('terminated')) };
    });
    assert.equal((await result).settlements.length, 1);
    assert.equal(tries, 2);
  });
});

describe('never passing part of the data off as all of it', () => {
  test('fails the whole run when page 3 fails for good', async () => {
    const payments = Array.from({ length: 450 }, (_, i) => payment(1000 + i, `ORD-${i}`));
    const paystack = fakePaystack({
      payments: payments.map(asSent),
      settlements: [settled('501', payments)],
    });
    let tries = 0;
    const request = interrupted(paystack, (path) => {
      if (!/settlement\/501.*[?&]page=3(&|$)/.test(path)) return undefined;
      tries++;
      return json({ status: false, message: 'Service unavailable' }, 503);
    });
    const { result, waits } = run(request);
    const error = await failure(result);
    assert.equal(tries, 5);
    assert.deepEqual(waits, [1, 2, 4, 8]);
    assert.equal(error.status, 503);
    assert.match(error.path, /^\/settlement\/501\/transactions\?.*page=3/);
    assert.match(error.message, /503.*Service unavailable.*[Nn]othing was returned/s);
  });

  test('says which key to use when Paystack rejects it', async () => {
    const reject = async () => json({ status: false, message: 'Invalid key' }, 401);
    await assert.rejects(
      fetchPaystackData({ from: '2026-12-01', to: '2026-12-28', request: reject }),
      /401 \("Invalid key"\)\. Check that you are sending your secret key, which starts with "sk_"/,
    );
  });

  test('does not try again when asking again cannot help', async () => {
    for (const status of [400, 401, 403, 404]) {
      const { result, waits } = run(async () =>
        json({ status: false, message: 'Invalid key' }, status),
      );
      const error = await failure(result);
      assert.equal(error.status, status);
      assert.match(error.message, /Invalid key/);
      assert.deepEqual(waits, []);
    }
  });

  test('keeps the original error when Paystack never answers', async () => {
    const lost = new Error('getaddrinfo ENOTFOUND');
    const error = await failure(run(() => Promise.reject(lost)).result);
    assert.equal(error.cause, lost);
    assert.equal(error.status, undefined);
  });

  const broken: Record<string, (path: string) => unknown> = {
    'the total does not match what was read': () => ({ total: 2, pageCount: 1 }),
    'the number of pages is missing': () => ({ total: 1 }),
    'the total is missing': () => ({ pageCount: 1 }),
    'there is no paging information': () => undefined,
  };
  for (const [name, meta] of Object.entries(broken)) {
    test(`fails when ${name}`, async () => {
      const account = smallAccount();
      const request = interrupted(fakePaystack(account), (path) =>
        path.startsWith('/settlement?')
          ? json({ status: true, data: [account.settlements[0]!.row], meta: meta(path) })
          : undefined,
      );
      const error = await failure(run(request).result);
      assert.match(error.path, /^\/settlement\?/);
      assert.doesNotMatch(error.message, /undefined|NaN/);
    });
  }

  test('fails when the same record comes twice and another is missing', async () => {
    const { row } = settled('501', []);
    const request = interrupted(fakePaystack(smallAccount()), (path) =>
      path.startsWith('/settlement?')
        ? json({ status: true, data: [row, row], meta: { total: 2, pageCount: 1 } })
        : undefined,
    );
    await failure(run(request).result);
  });

  test('fails when a payment list has more to give but no way to ask for it', async () => {
    const request = interrupted(fakePaystack(smallAccount()), (path) =>
      path.startsWith('/transaction')
        ? json({
            status: true,
            data: smallAccount().payments,
            meta: { total: 7_316, pageCount: 147 },
          })
        : undefined,
    );
    await failure(run(request).result);
  });

  test('fails when the payment list goes round in a circle', async () => {
    const request = interrupted(fakePaystack(smallAccount()), (path) =>
      path.startsWith('/transaction')
        ? json({ status: true, data: smallAccount().payments, meta: { next: 'same' } })
        : undefined,
    );
    await failure(run(request).result);
  });

  test('fails when the answer is not what Paystack sends', async () => {
    const answers = [
      new Response('<html>Sign in to the hotel wifi</html>'),
      new Response(''),
      json([]),
      json({ status: true, data: {} }),
      json({ status: true, data: [null], meta: { next: null } }),
      json({ status: true, data: [{ reference: 'no id' }], meta: { next: null } }),
      json({ status: false, message: 'No', data: [], meta: { next: null } }),
    ];
    for (const answer of answers) await failure(run(async () => answer.clone()).result);
  });

  test('fails when Paystack says the answer is not good, even if it looks like a list', async () => {
    const request = interrupted(fakePaystack(smallAccount()), (path) =>
      path.startsWith('/transaction')
        ? json({ status: false, message: 'Try later', data: [], meta: { next: null } })
        : undefined,
    );
    assert.match((await failure(run(request).result)).message, /Try later/);
  });

  test('fails when Paystack gives two versions of one payment that cannot both be right', async () => {
    for (const change of [{ amount: 1 }, { currency: 'USD' }, { reference: 'OTHER' }]) {
      const account = smallAccount();
      account.settlements[0]!.payments = [{ ...account.payments[0]!, ...change }];
      const error = await failure(run(fakePaystack(account).request).result);
      assert.match(error.message, /1001/);
    }
  });
});

describe('bad settings', () => {
  test('are refused before anything is requested', async () => {
    const request = () => assert.fail('nothing should be requested');
    const bad: Partial<FetchOptions>[] = [
      { from: '01/12/2026' },
      { to: '2026-02-30' },
      { from: '2026-12-29' },
      { utcOffsetMinutes: 0.5 },
    ];
    for (const extra of bad) await assert.rejects(run(request, extra).result, InputError);
  });
});
