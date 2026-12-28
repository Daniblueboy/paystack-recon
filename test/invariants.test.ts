import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseCsv } from '../src/csv.ts';
import type { BankCredit, Order, ReconcileInput, Settlement, Transaction } from '../src/index.ts';
import { reconcile } from '../src/index.ts';
import { reportToCsv } from '../src/report.ts';
import { cleanChain, credit, order, payment, settlement } from './helpers.ts';

/** A small repeatable random number generator, so a failure can be reproduced by its seed. */
function randomFrom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * limit);
  };
}

function shuffled<T>(items: readonly T[], random: (limit: number) => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = random(i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

const DATES = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-18', '2026-12-19', '2026-12-22'];

/** Invented data with every kind of fault mixed in. Few amounts are used, so clashes are common. */
function randomWorld(seed: number): ReconcileInput {
  const random = randomFrom(seed);
  const pick = <T>(items: readonly T[]): T => items[random(items.length)]!;
  const orders: Order[] = [];
  const transactions: Transaction[] = [];
  const settlements: Settlement[] = [];
  const bankCredits: BankCredit[] = [];

  for (let i = 0; i < 12; i++) {
    const reference = `ORD-${random(10) === 0 ? random(12) : i}`;
    const amount = pick([200_000, 500_000]);
    const currency = pick(['NGN', 'NGN', 'NGN', 'USD']);
    if (random(12) > 0) orders.push(order(reference, { amount, currency }));
    if (random(12) > 0) {
      transactions.push(
        payment(String(1000 + i), reference, {
          amount: random(10) > 0 ? amount : amount + 100,
          currency,
          fees: 3_000,
          status: pick(['success', 'success', 'success', 'success', 'reversed', 'failed', 'odd']),
          paid_at: `${pick(DATES)}T${pick(['09', '23'])}:30:00Z`,
        }),
      );
    }
  }

  for (let i = 0; i < 5; i++) {
    const currency = pick(['NGN', 'NGN', 'USD']);
    // Most payments land in one settlement. A few are in none, or in two.
    const inside = transactions.filter(
      (t, index) =>
        t.currency === currency && (index % 5 === i ? random(10) > 0 : random(30) === 0),
    );
    const one = settlement(String(500 + i), inside, {
      currency,
      status: random(6) > 0 ? 'success' : pick(['pending', 'failed']),
      settlement_date: DATES[i]!,
      deductions: random(6) === 0 ? 1_000 : null,
    });
    if (random(8) === 0) one.total_processed += 100;
    settlements.push(one);
    const arrives = one.total_amount > 0 && random(8) > 0;
    if (arrives) {
      const short = random(6) === 0 ? 50 : 0;
      bankCredits.push(
        credit(`B${i}`, one.total_amount - short, {
          currency,
          date: random(5) > 0 ? DATES[i]! : pick(DATES),
          narration: random(6) > 0 ? 'NIP PAYSTACK' : 'OTHER',
        }),
      );
    }
  }

  return {
    orders,
    transactions,
    settlements,
    bankCredits,
    asOf: pick(['2026-12-16', '2026-12-21', '2026-12-28']),
    options: random(2) === 0 ? { paystackNarration: 'PAYSTACK' } : {},
  };
}

const WORLDS = 2_000;

describe('across 2,000 random sets of invented data', () => {
  test('the order of the input never changes the report', () => {
    for (let seed = 1; seed <= WORLDS; seed++) {
      const world = randomWorld(seed);
      const random = randomFrom(seed + WORLDS);
      const mixed: ReconcileInput = {
        ...world,
        orders: shuffled(world.orders, random),
        transactions: shuffled(world.transactions, random),
        settlements: shuffled(world.settlements, random).map((s) => ({
          ...s,
          transactionIds: shuffled(s.transactionIds, random),
        })),
        bankCredits: shuffled(world.bankCredits!, random),
      };
      assert.deepEqual(reconcile(mixed), reconcile(world), `seed ${seed}`);
    }
  });

  test('every order is accounted for exactly once', () => {
    for (let seed = 1; seed <= WORLDS; seed++) {
      const world = randomWorld(seed);
      const report = reconcile(world);
      assert.equal(report.complete.length + report.stopped.length, world.orders.length);
      for (const { orders, complete, waiting, needsAttention } of report.summary.currencies) {
        assert.equal(orders.count, complete.count + waiting.count + needsAttention.count);
        assert.equal(orders.amount, complete.amount + waiting.amount + needsAttention.amount);
      }
    }
  });

  test('every stopped order has an issue that explains it', () => {
    for (let seed = 1; seed <= WORLDS; seed++) {
      const { stopped, issues } = reconcile(randomWorld(seed));
      for (const { orderRef, settlementId, reason } of stopped) {
        const explained = issues.some(
          (issue) =>
            issue.code === reason &&
            (issue.orderRef === orderRef ||
              (settlementId !== undefined && issue.settlementId === settlementId)),
        );
        assert.ok(explained, `seed ${seed}: ${orderRef} stopped by ${reason}`);
      }
    }
  });

  test('the report file leaves nothing out', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const report = reconcile(randomWorld(seed));
      const rows = parseCsv(reportToCsv(report))
        .slice(1)
        .map((row) => row.cells);
      const [orders, messages] = [rows.map((row) => row[0]), rows.map((row) => row[6])];
      const expected = [...report.complete, ...report.stopped].map((order) => order.orderRef);
      assert.deepEqual(orders.slice(0, expected.length), expected);
      for (const issue of report.issues) {
        assert.ok(messages.includes(issue.message), `seed ${seed}: ${issue.message}`);
      }
      const stoppedRows = rows.slice(report.complete.length, expected.length);
      assert.ok(
        stoppedRows.every((row) => row[6] !== ''),
        `seed ${seed}: a stop is unexplained`,
      );
    }
  });

  test('a complete order is proven by the data at every step', () => {
    let completed = 0;
    for (let seed = 1; seed <= WORLDS; seed++) {
      const world = randomWorld(seed);
      const report = reconcile(world);
      const settlementByCredit = new Map<string, string>();

      for (const done of report.complete) {
        completed++;
        // Worked out again here from the raw data, without using the library.
        const paid = world.transactions.filter(
          (t) => t.reference === done.orderRef && t.status === 'success',
        );
        assert.equal(paid.length, 1);
        assert.equal(paid[0]!.id, done.transactionId);
        assert.equal(paid[0]!.amount, done.amount);
        assert.equal(paid[0]!.currency, done.currency);
        assert.equal(world.orders.filter((o) => o.reference === done.orderRef).length, 1);

        const holders = world.settlements.filter((s) =>
          s.transactionIds.includes(done.transactionId),
        );
        assert.equal(holders.length, 1);
        const [holder] = holders;
        assert.equal(holder!.id, done.settlementId);
        assert.equal(holder!.status, 'success');
        assert.equal(holder!.deductions, null);

        const equal = world.bankCredits!.find((c) => c.id === done.bankCreditId)!;
        assert.equal(equal.amount, holder!.total_amount);
        assert.equal(equal.currency, holder!.currency);
        assert.ok(equal.date >= holder!.settlement_date);

        // One bank credit never stands for two settlements.
        const claimed = settlementByCredit.get(done.bankCreditId!);
        assert.ok(claimed === undefined || claimed === done.settlementId, `seed ${seed}`);
        settlementByCredit.set(done.bankCreditId!, done.settlementId);
      }
    }
    // Guards against the checks above passing only because nothing was ever complete.
    assert.ok(completed > 500, `only ${completed} complete orders were generated`);
  });
});

describe('a pure function', () => {
  function freeze<T>(value: T): T {
    if (typeof value === 'object' && value !== null) Object.values(value).forEach(freeze);
    return Object.freeze(value);
  }

  test('never changes the data it is given', () => {
    assert.doesNotThrow(() => reconcile(freeze(randomWorld(7))));
  });

  test('gives a report that survives being saved as JSON', () => {
    const report = reconcile(randomWorld(7));
    assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  });

  test('does not read the clock', (t) => {
    const before = reconcile(cleanChain());
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2031-01-01') });
    assert.deepEqual(reconcile(cleanChain()), before);
  });
});
