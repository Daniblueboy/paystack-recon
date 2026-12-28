import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ReconcileOptions } from '../src/index.ts';
import { InputError, ISSUE_CODES, reconcile } from '../src/index.ts';
import { cleanChain, payment, settlement } from './helpers.ts';

/** The clean chain, plus one payment with no order made on each side of 14 December. */
function check(options: ReconcileOptions) {
  const { orders, transactions, asOf } = cleanChain();
  const all = [
    ...transactions,
    payment('900', 'BEFORE', { paid_at: '2026-12-13T10:00:00Z' }),
    payment('950', 'SAME-DAY'),
    payment('999', 'AFTER', { paid_at: '2026-12-15T10:00:00Z' }),
  ];
  const report = reconcile({
    orders,
    transactions: all,
    settlements: [settlement('501', all)],
    asOf,
    options,
  });
  const unmatched = report.issues.filter((issue) => issue.code === 'PAYMENT_WITHOUT_ORDER');
  return { report, unmatched: unmatched.map((issue) => issue.transactionId) };
}

describe('the period the orders cover', () => {
  test('is everything, unless the user says otherwise', () => {
    assert.deepEqual(check({}).unmatched, ['900', '950', '999']);
  });

  test('stops payments outside it being reported as having no order', () => {
    assert.deepEqual(check({ ordersFrom: '2026-12-14' }).unmatched, ['950', '999']);
    assert.deepEqual(check({ ordersTo: '2026-12-14' }).unmatched, ['900', '950']);
  });

  test('never hides those payments without saying so', () => {
    const { report, unmatched } = check({ ordersFrom: '2026-12-14', ordersTo: '2026-12-14' });
    assert.deepEqual(unmatched, ['950']);
    assert.ok(
      report.notes.includes(
        '2 payments with no order were made outside the dates your orders cover, so they were not reported.',
      ),
      report.notes.join('\n'),
    );
    assert.equal(report.summary.currencies[0]!.payments.count, 4);
  });

  test('is the first thing to check when a payment has no order', () => {
    const issue = check({}).report.issues.find((one) => one.transactionId === '900')!;
    assert.match(issue.message, /on 13 December 2026/);
    assert.match(ISSUE_CODES[issue.code].nextStep, /^Check that your order list covers that date/);
  });

  test('must be real dates in the right order', () => {
    for (const options of [
      { ordersFrom: '14/12/2026' },
      { ordersTo: '2026-02-30' },
      { ordersFrom: '2026-12-15', ordersTo: '2026-12-14' },
    ]) {
      assert.throws(() => check(options), InputError);
    }
  });
});
