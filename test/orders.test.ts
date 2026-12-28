import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ReconcileInput, Transaction } from '../src/index.ts';
import { reconcile } from '../src/index.ts';
import { cleanChain, credit, LONG_AFTER, order, payment, settlement, TUESDAY } from './helpers.ts';

const codes = (input: ReconcileInput) => reconcile(input).issues.map((issue) => issue.code);

describe('where an order stopped', () => {
  test('stops at payment when the payment did not happen', () => {
    const base = cleanChain();
    const report = reconcile({ ...base, orders: [order('ORD-2', { amount: 70_000 })] });
    assert.deepEqual(report.complete, []);
    assert.deepEqual(report.stopped, [
      {
        orderRef: 'ORD-2',
        amount: 70_000,
        currency: 'NGN',
        stoppedAt: 'payment',
        reason: 'ORDER_PAYMENT_NOT_FOUND',
        severity: 'problem',
      },
    ]);
  });

  test('stops at settlement when the payment is in no settlement', () => {
    const report = reconcile({ ...cleanChain(), settlements: [], bankCredits: [], asOf: TUESDAY });
    assert.deepEqual(report.stopped, [
      {
        orderRef: 'ORD-1',
        amount: 500_000,
        currency: 'NGN',
        stoppedAt: 'settlement',
        reason: 'PAYMENT_NOT_YET_SETTLED',
        severity: 'info',
        transactionId: '1001',
      },
    ]);
  });

  test('stops at bank when the credit is missing', () => {
    const report = reconcile({ ...cleanChain(), bankCredits: [] });
    assert.deepEqual(report.stopped, [
      {
        orderRef: 'ORD-1',
        amount: 500_000,
        currency: 'NGN',
        stoppedAt: 'bank',
        reason: 'BANK_CREDIT_NOT_FOUND',
        severity: 'problem',
        transactionId: '1001',
        settlementId: '501',
      },
    ]);
  });

  test('is never complete when its settlement has an open question', () => {
    const base = cleanChain();
    const report = reconcile({
      ...base,
      settlements: [settlement('501', base.transactions, { deductions: 50_000 })],
    });
    assert.deepEqual(report.complete, []);
    assert.equal(report.stopped[0]?.stoppedAt, 'settlement');
    assert.equal(report.stopped[0]?.reason, 'SETTLEMENT_NEEDS_REVIEW');
  });

  test('is never complete when the amount paid was wrong, even if the money arrived', () => {
    const report = reconcile({ ...cleanChain(), orders: [order('ORD-1', { amount: 600_000 })] });
    assert.deepEqual(report.complete, []);
    assert.equal(report.stopped[0]?.reason, 'ORDER_AMOUNT_MISMATCH');
  });

  describe('when the shop adds the Paystack fee to what the customer pays', () => {
    const paidWith = (extra: Partial<Transaction>) => {
      const transactions = [payment('1001', 'ORD-1', extra)];
      return reconcile({
        orders: [order('ORD-1', { amount: 500_000 })],
        transactions,
        settlements: [settlement('501', transactions)],
        asOf: LONG_AFTER,
      });
    };

    test('the order is complete, and a note says the fee was added', () => {
      const report = paidWith({ amount: 517_767, fees: 17_767 });
      assert.deepEqual(report.issues, []);
      assert.equal(report.complete[0]?.amount, 500_000);
      assert.match(report.notes.join('\n'), /^1 order was paid with Paystack's fee added on top/m);
    });

    test("one kobo over is allowed, because Paystack's formula adds it", () => {
      assert.deepEqual(paidWith({ amount: 517_768, fees: 17_767 }).issues, []);
    });

    const different: Record<string, Partial<Transaction>> = {
      'two kobo over': { amount: 517_769, fees: 17_767 },
      'one kobo short': { amount: 517_766, fees: 17_767 },
      'more, with no fee known': { amount: 517_767, fees: null },
      'one kobo more, with no fee charged': { amount: 500_001, fees: 0 },
    };
    for (const [name, extra] of Object.entries(different)) {
      test(`still reports ${name}`, () => {
        const report = paidWith(extra);
        assert.equal(report.stopped[0]?.reason, 'ORDER_AMOUNT_MISMATCH');
        assert.doesNotMatch(report.notes.join('\n'), /added on top/);
      });
    }

    test('never compares two currencies', () => {
      const transactions = [payment('1001', 'ORD-1', { amount: 517_767, fees: 17_767 })];
      const report = reconcile({
        orders: [order('ORD-1', { currency: 'USD' })],
        transactions,
        settlements: [settlement('501', transactions)],
        asOf: LONG_AFTER,
      });
      assert.equal(report.stopped[0]?.reason, 'ORDER_CURRENCY_MISMATCH');
    });

    test('counts every such order in one note', () => {
      const transactions = ['1', '2'].map((n) =>
        payment(`100${n}`, `ORD-${n}`, { amount: 517_767, fees: 17_767 }),
      );
      const { notes } = reconcile({
        orders: [order('ORD-1'), order('ORD-2')],
        transactions,
        settlements: [settlement('501', transactions)],
        asOf: LONG_AFTER,
      });
      assert.equal(notes.filter((note) => /^2 orders were paid with/.test(note)).length, 1);
    });
  });

  test('stops both orders when they share a reference', () => {
    const report = reconcile({
      ...cleanChain(),
      orders: [order('ORD-1'), order('ORD-1', { amount: 90_000 })],
    });
    assert.deepEqual(report.complete, []);
    assert.equal(report.stopped.length, 2);
  });

  test('uses the successful payment when an earlier try with the same reference failed', () => {
    const base = cleanChain();
    const failed = payment('1000', 'ORD-1', { status: 'failed', fees: null, paid_at: null });
    const report = reconcile({ ...base, transactions: [failed, ...base.transactions] });
    assert.deepEqual(report.issues, []);
    assert.equal(report.complete[0]?.transactionId, '1001');
  });
});

describe('when no bank credits are supplied', () => {
  const { bankCredits: _left, ...withoutBank } = cleanChain();

  test('stops at settlement and says the bank step was not checked', () => {
    const report = reconcile(withoutBank);
    assert.equal(report.bankChecked, false);
    assert.deepEqual(report.issues, []);
    assert.equal(report.complete[0]?.settlementId, '501');
    assert.equal('bankCreditId' in report.complete[0]!, false);
    assert.match(report.notes.join(' '), /bank .*not checked/i);
  });

  test('an empty list still means the bank was checked', () => {
    const report = reconcile({ ...withoutBank, bankCredits: [] });
    assert.equal(report.bankChecked, true);
    assert.deepEqual(report.notes, []);
    assert.deepEqual(codes({ ...withoutBank, bankCredits: [] }), ['BANK_CREDIT_NOT_FOUND']);
  });
});

describe('summary', () => {
  const naira = payment('1001', 'ORD-1');
  const dollars = payment('1002', 'ORD-2', { currency: 'USD', amount: 20_000, fees: 780 });
  const input: ReconcileInput = {
    orders: [
      order('ORD-1'),
      order('ORD-2', { currency: 'USD', amount: 20_000 }),
      order('ORD-3', { amount: 150_000 }),
      order('ORD-4', { amount: 80_000 }),
    ],
    transactions: [
      naira,
      dollars,
      payment('1003', 'ORD-3', { amount: 150_000, fees: 2_250, paid_at: '2026-12-15T09:00:00Z' }),
    ],
    settlements: [settlement('501', [naira]), settlement('502', [dollars], { currency: 'USD' })],
    bankCredits: [credit('B1', 482_500), credit('B2', 19_220, { currency: 'USD' })],
    asOf: '2026-12-16',
  };

  test('keeps currencies apart and accounts for every order', () => {
    const { summary } = reconcile(input);
    assert.deepEqual(summary.issues, { problem: 1, review: 0, info: 1 });
    assert.deepEqual(summary.currencies, [
      {
        currency: 'NGN',
        orders: { count: 3, amount: 730_000 },
        complete: { count: 1, amount: 500_000 },
        waiting: { count: 1, amount: 150_000 },
        needsAttention: { count: 1, amount: 80_000 },
        payments: { count: 2, amount: 650_000 },
        settlementsPaid: { count: 1, amount: 482_500 },
        bankCreditsMatched: { count: 1, amount: 482_500 },
      },
      {
        currency: 'USD',
        orders: { count: 1, amount: 20_000 },
        complete: { count: 1, amount: 20_000 },
        waiting: { count: 0, amount: 0 },
        needsAttention: { count: 0, amount: 0 },
        payments: { count: 1, amount: 20_000 },
        settlementsPaid: { count: 1, amount: 19_220 },
        bankCreditsMatched: { count: 1, amount: 19_220 },
      },
    ]);
  });

  test('refuses totals too large to hold exactly', () => {
    const huge = Number.MAX_SAFE_INTEGER;
    assert.throws(
      () =>
        reconcile({
          orders: [order('A', { amount: huge }), order('B', { amount: huge })],
          transactions: [],
          settlements: [],
          asOf: TUESDAY,
        }),
      /too large/,
    );
  });
});

describe('messages', () => {
  test('write amounts and dates the way a shop owner would', () => {
    const base = cleanChain();
    const { message } = reconcile({ ...base, bankCredits: [] }).issues[0]!;
    assert.match(message, /NGN 4,825\.00/);
    assert.match(message, /15 December 2026/);
  });

  test('write small and large amounts exactly', () => {
    const message = (amount: number) =>
      reconcile({
        orders: [order('ORD-9', { amount })],
        transactions: [],
        settlements: [],
        asOf: TUESDAY,
      }).issues[0]!.message;
    assert.match(message(5), /NGN 0\.05/);
    assert.match(message(100), /NGN 1\.00/);
    assert.match(message(9_007_199_254_740_991), /NGN 90,071,992,547,409\.91/);
  });
});
