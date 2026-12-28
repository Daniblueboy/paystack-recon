import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ReconcileInput, ReconcileOptions, Settlement, Transaction } from '../src/index.ts';
import { reconcile } from '../src/index.ts';
import { cleanChain, credit, order, payment, settlement, TUESDAY } from './helpers.ts';

const codes = (input: ReconcileInput) => reconcile(input).issues.map((issue) => issue.code);

/** The code reported for one unsettled payment. */
function unsettled(
  paid_at: string,
  asOf: string,
  options: ReconcileOptions = {},
  currency = 'NGN',
) {
  return codes({
    orders: [order('ORD-1', { currency })],
    transactions: [payment('1001', 'ORD-1', { paid_at, currency })],
    settlements: [],
    asOf,
    options,
  })[0];
}

describe('when a payout is due', () => {
  test('a Friday payment is due on Monday, not Saturday', () => {
    assert.equal(unsettled('2026-12-18T10:00:00Z', '2026-12-21'), 'PAYMENT_NOT_YET_SETTLED');
    assert.equal(unsettled('2026-12-18T10:00:00Z', '2026-12-22'), 'PAYMENT_SETTLEMENT_LATE');
  });

  test('a Saturday payment is also due on Monday', () => {
    assert.equal(unsettled('2026-12-19T10:00:00Z', '2026-12-21'), 'PAYMENT_NOT_YET_SETTLED');
    assert.equal(unsettled('2026-12-19T10:00:00Z', '2026-12-22'), 'PAYMENT_SETTLEMENT_LATE');
  });

  test('public holidays given by the user are skipped', () => {
    const options = { holidays: ['2026-12-25', '2026-12-28'] };
    assert.equal(unsettled('2026-12-24T10:00:00Z', '2026-12-29'), 'PAYMENT_SETTLEMENT_LATE');
    assert.equal(
      unsettled('2026-12-24T10:00:00Z', '2026-12-29', options),
      'PAYMENT_NOT_YET_SETTLED',
    );
  });

  test('a payment just after midnight in Nigeria counts as that day', () => {
    // 23:30 on Monday in UTC is 00:30 on Tuesday in Lagos.
    const paidAt = '2026-12-14T23:30:00.000Z';
    assert.equal(unsettled(paidAt, '2026-12-16'), 'PAYMENT_NOT_YET_SETTLED');
    assert.equal(
      unsettled(paidAt, '2026-12-16', { utcOffsetMinutes: 0 }),
      'PAYMENT_SETTLEMENT_LATE',
    );
  });

  test('uses the timeline for the currency, or the one the user sets', () => {
    const paidAt = '2026-12-14T10:00:00Z';
    assert.equal(unsettled(paidAt, '2026-12-16', {}, 'KES'), 'PAYMENT_NOT_YET_SETTLED');
    assert.equal(unsettled(paidAt, '2026-12-17', {}, 'KES'), 'PAYMENT_SETTLEMENT_LATE');
    const options = { settlementWorkingDays: { NGN: 5 } };
    assert.equal(unsettled(paidAt, '2026-12-21', options), 'PAYMENT_NOT_YET_SETTLED');
  });

  test('asks for a timeline when it does not know the currency', () => {
    assert.throws(
      () => unsettled('2026-12-14T10:00:00Z', '2026-12-16', {}, 'RWF'),
      /settlementWorkingDays.*RWF/,
    );
    const options = { settlementWorkingDays: { RWF: 1 } };
    assert.equal(
      unsettled('2026-12-14T10:00:00Z', '2026-12-15', options, 'RWF'),
      'PAYMENT_NOT_YET_SETTLED',
    );
  });

  test('a pending settlement dated on a Saturday is not late until Tuesday', () => {
    const base = cleanChain();
    const pending = settlement('501', base.transactions, {
      status: 'pending',
      settlement_date: '2026-12-19T00:00:00.000Z',
    });
    const at = (asOf: string) => codes({ ...base, settlements: [pending], bankCredits: [], asOf });
    assert.deepEqual(at('2026-12-21'), ['SETTLEMENT_PENDING']);
    assert.deepEqual(at('2026-12-22'), ['SETTLEMENT_LATE']);
  });
});

describe('what is inside a settlement', () => {
  const paid = payment('1001', 'ORD-1');

  /** Runs one settlement with a bank credit equal to its total. */
  function check(payments: Transaction[], extra: Partial<Settlement> = {}) {
    const one = settlement('501', payments, extra);
    return reconcile({
      orders: payments.map((p) => order(p.reference, { amount: p.amount, currency: p.currency })),
      transactions: payments,
      settlements: [one],
      bankCredits: one.total_amount > 0 ? [credit('B1', one.total_amount)] : [],
      asOf: '2026-12-28',
    });
  }
  const found = (report: ReturnType<typeof check>) => report.issues.map((issue) => issue.code);

  test('empty deduction values mean there were no deductions', () => {
    for (const deductions of [null, undefined, 0, '0', '', [], {}]) {
      assert.deepEqual(found(check([paid], { deductions })), []);
    }
  });

  test('an effective amount that differs is reviewed, and no bank credit is guessed', () => {
    const report = check([paid], { effective_amount: 400_000 });
    assert.deepEqual(found(report), ['SETTLEMENT_NEEDS_REVIEW']);
    assert.equal(report.summary.currencies[0]?.bankCreditsMatched.count, 0);
  });

  test('totals that differ because of a split payment are reviewed, not called wrong', () => {
    const split = payment('1001', 'ORD-1', { subaccount: { subaccount_code: 'ACCT_example' } });
    const totals = { total_processed: 350_000, total_amount: 332_500, effective_amount: 332_500 };
    assert.deepEqual(found(check([split], totals)), ['SETTLEMENT_NEEDS_REVIEW']);
    assert.deepEqual(found(check([paid], totals)), ['SETTLEMENT_TOTAL_MISMATCH']);
  });

  test('empty split details do not count as a split', () => {
    const plain = payment('1001', 'ORD-1', { subaccount: {}, split: {}, fees_split: null });
    const totals = { total_processed: 350_000, total_amount: 332_500, effective_amount: 332_500 };
    assert.deepEqual(found(check([plain], totals)), ['SETTLEMENT_TOTAL_MISMATCH']);
  });

  test('a payment refunded after settlement does not make a correct settlement look wrong', () => {
    const refunded = payment('1002', 'ORD-2', { status: 'reversed' });
    const report = check([paid, refunded]);
    assert.deepEqual(found(report), ['PAYMENT_REVERSED']);
    assert.deepEqual(
      report.complete.map((o) => o.orderRef),
      ['ORD-1'],
    );
  });

  test('totals that differ with a refunded payment inside are reviewed', () => {
    const refunded = payment('1002', 'ORD-2', { status: 'reversed' });
    const totals = { total_processed: 500_000, total_fees: 17_500, total_amount: 482_500 };
    const report = check([paid, refunded], { ...totals, effective_amount: 482_500 });
    assert.deepEqual(found(report).sort(), ['PAYMENT_REVERSED', 'SETTLEMENT_NEEDS_REVIEW']);
  });

  test('fees that do not add up are reported with both figures', () => {
    const report = check([paid], {
      total_fees: 20_000,
      total_amount: 480_000,
      effective_amount: 480_000,
    });
    assert.deepEqual(found(report), ['SETTLEMENT_TOTAL_MISMATCH']);
    assert.equal(report.issues[0]?.expectedAmount, 20_000);
    assert.equal(report.issues[0]?.actualAmount, 17_500);
  });

  test('a payment with no fee recorded is reviewed when the fees do not add up', () => {
    const noFee = payment('1001', 'ORD-1', { fees: null });
    const totals = { total_fees: 17_500, total_amount: 482_500, effective_amount: 482_500 };
    assert.deepEqual(found(check([noFee], totals)), ['SETTLEMENT_NEEDS_REVIEW']);
  });

  test('a settlement whose own totals disagree is reported', () => {
    const report = check([paid], { total_amount: 480_000, effective_amount: 480_000 });
    assert.deepEqual(found(report), ['SETTLEMENT_TOTAL_MISMATCH']);
    assert.equal(report.issues[0]?.expectedAmount, 482_500);
    assert.equal(report.issues[0]?.actualAmount, 480_000);
  });

  test('payments in another currency are never added to the total', () => {
    const dollars = payment('1002', 'ORD-2', { currency: 'USD', amount: 100, fees: 0 });
    const report = check([paid, dollars]);
    assert.deepEqual(found(report), ['SETTLEMENT_NEEDS_REVIEW']);

    // With a split payment inside, a wrongly mixed total would show up as "do not add up".
    const splitDollars = { ...dollars, subaccount: { subaccount_code: 'ACCT_example' } };
    const totals = { total_processed: 500_000, total_amount: 482_500, effective_amount: 482_500 };
    const { message } = check([paid, splitDollars], totals).issues[0]!;
    assert.match(message, /another currency/);
    assert.doesNotMatch(message, /add up/);
  });

  test('a settlement that lists a payment that never succeeded is reviewed', () => {
    const failed = payment('1002', 'ORD-2', { status: 'failed' });
    assert.deepEqual(found(check([paid, failed])).sort(), [
      'ORDER_PAYMENT_NOT_SUCCESSFUL',
      'SETTLEMENT_NEEDS_REVIEW',
    ]);
  });

  test('a settlement that pays nothing, or less than nothing, is reviewed', () => {
    const tiny = payment('1001', 'ORD-1', { amount: 1, fees: 1 });
    assert.deepEqual(found(check([tiny])), ['SETTLEMENT_NEEDS_REVIEW']);
    const owed = { total_amount: -5_000, effective_amount: -5_000 };
    assert.deepEqual(found(check([paid], owed)), ['SETTLEMENT_NEEDS_REVIEW']);
  });

  test('a status that is not documented is reviewed', () => {
    assert.deepEqual(found(check([paid], { status: 'processing' })), ['SETTLEMENT_NEEDS_REVIEW']);
  });

  test('a pending settlement is not checked for totals, because it can still change', () => {
    const base = cleanChain();
    const pending = settlement('501', [paid], { status: 'pending', total_processed: 1 });
    const input = { ...base, settlements: [pending], bankCredits: [], asOf: TUESDAY };
    assert.deepEqual(codes(input), ['SETTLEMENT_PENDING']);
  });

  test('says when several payments are missing from the export', () => {
    const others = ['2001', '2002', '2003', '2004', '2005'].map((id) => payment(id, `X-${id}`));
    const base = cleanChain();
    const one = settlement('501', [paid, ...others]);
    const report = reconcile({
      ...base,
      settlements: [one],
      bankCredits: [credit('B1', one.total_amount)],
    });
    assert.deepEqual(found(report), ['SETTLEMENT_PAYMENT_NOT_SUPPLIED']);
    assert.deepEqual(
      report.issues[0]?.relatedIds,
      others.map((p) => p.id),
    );
    assert.match(report.issues[0]!.message, /5 payments/);
  });
});
