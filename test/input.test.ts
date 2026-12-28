import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ReconcileInput } from '../src/index.ts';
import { InputError, reconcile } from '../src/index.ts';
import { cleanChain, credit, order, payment, settlement } from './helpers.ts';

/** Runs the check with untyped data, the way a plain JavaScript caller could. */
const run = (changes: Record<string, unknown>) =>
  reconcile({ ...cleanChain(), ...changes } as ReconcileInput);

function problems(changes: Record<string, unknown>): readonly string[] {
  try {
    run(changes);
  } catch (error) {
    assert.ok(error instanceof InputError, `expected an InputError, got ${String(error)}`);
    return error.problems;
  }
  return [];
}

describe('IDs', () => {
  test('two IDs above the safe limit that differ by one are kept apart', () => {
    const first = payment('18446744073709551614', 'ORD-1');
    const second = payment('18446744073709551615', 'ORD-2');
    const report = reconcile({
      ...cleanChain(),
      orders: [order('ORD-1'), order('ORD-2')],
      transactions: [first, second],
      settlements: [settlement('9007199254740993', [first])],
      asOf: '2026-12-16',
    });
    assert.equal(report.complete[0]?.transactionId, '18446744073709551614');
    assert.equal(report.complete[0]?.settlementId, '9007199254740993');
    assert.equal(report.issues[0]?.code, 'PAYMENT_SETTLEMENT_LATE');
    assert.equal(report.issues[0]?.transactionId, '18446744073709551615');
  });

  test('a number that may already have been rounded is refused', () => {
    // The literal below is above the safe limit on purpose.
    const id = Number('9007199254740993');
    assert.match(problems({ transactions: [payment(id, 'ORD-1')] })[0]!, /transactions\[0\]\.id/);
  });

  test('1001 and "1001" are the same ID', () => {
    const paid = payment(1001, 'ORD-1');
    const report = run({
      transactions: [paid],
      settlements: [settlement(501, [payment('1001', 'ORD-1')])],
    });
    assert.deepEqual(report.issues, []);
    assert.equal(report.complete[0]?.transactionId, '1001');
  });
});

describe('the order of the report', () => {
  test('lists IDs by size and then text, whatever order they came in', () => {
    // "10" sorts before "9" as text, and "1a" sits between them, so a careless sort would
    // give a different answer for each of these.
    const orders = [
      ['9', '10', '1a'],
      ['9', '1a', '10'],
      ['10', '9', '1a'],
      ['10', '1a', '9'],
      ['1a', '9', '10'],
      ['1a', '10', '9'],
    ];
    for (const ids of orders) {
      const report = run({ orders: [], transactions: ids.map((id) => payment(id, `REF-${id}`)) });
      const listed = report.issues
        .filter((issue) => issue.code === 'PAYMENT_WITHOUT_ORDER')
        .map((issue) => issue.transactionId);
      assert.deepEqual(listed, ['9', '10', '1a']);
    }
  });
});

describe('repeated rows', () => {
  test('identical repeats are counted once and mentioned', () => {
    const paid = payment('1001', 'ORD-1');
    const report = run({
      transactions: [paid, { ...paid }],
      bankCredits: [credit('B1', 482_500), credit('B1', 482_500)],
    });
    assert.deepEqual(report.issues, []);
    assert.equal(report.summary.currencies[0]?.payments.count, 1);
    assert.equal(report.notes.length, 2);
    assert.match(report.notes.join(' '), /counted once/);
  });

  test('repeats that disagree are refused', () => {
    const rows = [payment('1001', 'ORD-1'), payment('1001', 'ORD-1', { amount: 1 })];
    assert.match(problems({ transactions: rows })[0]!, /1001.*different/);
    const paid = payment('1001', 'ORD-1');
    const twice = [settlement('501', [paid]), settlement('501', [])];
    assert.match(problems({ settlements: twice })[0]!, /501.*different/);
  });
});

describe('input that cannot be trusted', () => {
  test('amounts must be whole numbers in the subunit', () => {
    for (const amount of [10.5, '500000', NaN, Infinity, -1, null, undefined, 2 ** 53]) {
      assert.match(
        problems({ orders: [{ ...order('ORD-1'), amount }] })[0]!,
        /orders\[0\]\.amount/,
      );
    }
  });

  test('a bank credit must be money in', () => {
    assert.match(problems({ bankCredits: [credit('B1', 0)] })[0]!, /bankCredits\[0\]\.amount/);
    assert.match(problems({ bankCredits: [credit('B1', -5)] })[0]!, /bankCredits\[0\]\.amount/);
  });

  test('dates are never guessed', () => {
    for (const date of ['14/12/2026', '12/14/2026', '2026-02-30', '2026-13-01', 'soon', '', 5]) {
      assert.match(problems({ bankCredits: [credit('B1', 1, { date } as never)] })[0]!, /\.date/);
    }
    assert.deepEqual(
      problems({ bankCredits: [credit('B1', 482_500, { date: '2026-12-15' })] }),
      [],
    );
  });

  test('a time without a time zone is refused', () => {
    const paid_at = '2026-12-14T10:00:00';
    assert.match(
      problems({ transactions: [payment('1001', 'ORD-1', { paid_at })] })[0]!,
      /transactions\[0\]\.paid_at.*time zone/,
    );
  });

  test('a successful payment must say when it was paid', () => {
    const paid = payment('1001', 'ORD-1', { paid_at: null });
    assert.match(problems({ transactions: [paid] })[0]!, /transactions\[0\]\.paid_at/);
  });

  test('a settlement must list its transaction IDs', () => {
    const { transactionIds: _left, ...bare } = settlement('501', []);
    assert.match(problems({ settlements: [bare] })[0]!, /settlements\[0\]\.transactionIds/);
  });

  test('currency must be a three-letter code', () => {
    assert.match(
      problems({ orders: [order('A', { currency: '₦' })] })[0]!,
      /orders\[0\]\.currency/,
    );
    assert.deepEqual(problems({ orders: [order('ORD-1', { currency: 'ngn' })] }), []);
  });

  test('a reference cannot be blank', () => {
    assert.match(problems({ orders: [order(' ')] })[0]!, /orders\[0\]\.reference/);
  });

  test('asOf must be a plain date', () => {
    for (const asOf of [undefined, '28-12-2026', '2026-12-28T00:00:00Z', new Date(0)]) {
      assert.match(problems({ asOf })[0]!, /asOf/);
    }
  });

  test('lists must be lists of records', () => {
    assert.match(problems({ orders: undefined })[0]!, /orders/);
    assert.match(problems({ transactions: { data: [] } })[0]!, /transactions/);
    assert.match(problems({ bankCredits: null })[0]!, /bankCredits/);
    assert.match(problems({ orders: [null] })[0]!, /orders\[0\]/);
    assert.throws(() => reconcile(undefined as never), InputError);
  });

  test('options are checked, including misspelt ones', () => {
    for (const options of [
      { bankDateWindowDays: -1 },
      { bankDateWindowDays: 1.5 },
      { settlementWorkingDays: { NGN: '1' } },
      { settlementWorkingDays: { naira: 1 } },
      { holidays: ['25/12/2026'] },
      { holidays: '2026-12-25' },
      { utcOffsetMinutes: 9_999 },
      { paystackNarration: '  ' },
      { bankWindow: 3 },
    ]) {
      assert.equal(problems({ options }).length, 1, JSON.stringify(options));
    }
  });

  test('every problem is listed at once, up to a limit', () => {
    const two = problems({ orders: [order('', { amount: 1.5 })] });
    assert.equal(two.length, 2);
    const many = Array.from({ length: 500 }, () => order(''));
    const listed = problems({ orders: many });
    assert.equal(listed.length, 21);
    assert.match(listed.at(-1)!, /480 more/);
  });

  test('the error never repeats customer details from other fields', () => {
    const paid = { ...payment('1001', 'ORD-1'), amount: 'x', customer: { email: 'a@example.com' } };
    assert.doesNotMatch(problems({ transactions: [paid] }).join(), /example\.com/);
  });
});
