import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Issue, IssueCode, ReconcileInput } from '../src/index.ts';
import { ISSUE_CODES, reconcile } from '../src/index.ts';
import {
  cleanChain,
  credit,
  LONG_AFTER,
  MONDAY,
  order,
  payment,
  settlement,
  TUESDAY,
} from './helpers.ts';

interface Case {
  when: string;
  input: () => ReconcileInput;
  /** The parts of the issue that must match. */
  expect: Partial<Issue>;
}

// Each case must produce exactly one issue, so a code that fires too eagerly fails here too.
const CASES: Record<IssueCode, Case> = {
  ORDER_PAYMENT_NOT_FOUND: {
    when: 'no payment has the order reference',
    input: () => {
      const base = cleanChain();
      return { ...base, orders: [...base.orders, order('ORD-2')] };
    },
    expect: { orderRef: 'ORD-2' },
  },
  ORDER_PAYMENT_NOT_SUCCESSFUL: {
    when: 'the customer abandoned the payment',
    input: () => ({
      ...cleanChain(),
      transactions: [payment('1001', 'ORD-1', { status: 'abandoned', fees: null, paid_at: null })],
      settlements: [],
      bankCredits: [],
    }),
    expect: { orderRef: 'ORD-1', transactionId: '1001' },
  },
  ORDER_AMOUNT_MISMATCH: {
    when: 'the customer paid less than the order total',
    input: () => ({ ...cleanChain(), orders: [order('ORD-1', { amount: 600_000 })] }),
    expect: {
      orderRef: 'ORD-1',
      transactionId: '1001',
      currency: 'NGN',
      expectedAmount: 600_000,
      actualAmount: 500_000,
    },
  },
  ORDER_CURRENCY_MISMATCH: {
    when: 'the order is in dollars and the payment is in naira',
    input: () => ({ ...cleanChain(), orders: [order('ORD-1', { currency: 'USD' })] }),
    expect: { orderRef: 'ORD-1', transactionId: '1001' },
  },
  PAYMENT_WITHOUT_ORDER: {
    when: 'a successful payment has no order',
    input: () => ({ ...cleanChain(), orders: [] }),
    expect: { transactionId: '1001' },
  },
  DUPLICATE_ORDER_REFERENCE: {
    when: 'two orders share a reference',
    input: () => ({ ...cleanChain(), orders: [order('ORD-1'), order('ORD-1')] }),
    expect: { orderRef: 'ORD-1' },
  },
  DUPLICATE_PAYMENT_REFERENCE: {
    when: 'two successful payments share a reference',
    input: () => {
      const payments = [payment('1001', 'ORD-1'), payment('1002', 'ORD-1')];
      return {
        ...cleanChain(),
        transactions: payments,
        settlements: [settlement('501', payments)],
        bankCredits: [credit('B1', 965_000)],
      };
    },
    expect: { orderRef: 'ORD-1', relatedIds: ['1001', '1002'] },
  },
  PAYMENT_REVERSED: {
    when: 'the payment was refunded',
    input: () => ({
      ...cleanChain(),
      transactions: [payment('1001', 'ORD-1', { status: 'reversed' })],
      settlements: [],
      bankCredits: [],
    }),
    expect: { orderRef: 'ORD-1', transactionId: '1001' },
  },
  PAYMENT_STATUS_UNKNOWN: {
    when: 'Paystack returns a status that is not documented',
    input: () => ({
      ...cleanChain(),
      transactions: [payment('1001', 'ORD-1', { status: 'on-hold' })],
      settlements: [],
      bankCredits: [],
    }),
    expect: { orderRef: 'ORD-1', transactionId: '1001' },
  },
  PAYMENT_NOT_YET_SETTLED: {
    when: 'the payout is due today',
    input: () => ({ ...cleanChain(), settlements: [], bankCredits: [], asOf: TUESDAY }),
    expect: { orderRef: 'ORD-1', transactionId: '1001' },
  },
  PAYMENT_SETTLEMENT_LATE: {
    when: 'the payout was due yesterday',
    input: () => ({ ...cleanChain(), settlements: [], bankCredits: [], asOf: '2026-12-16' }),
    expect: { orderRef: 'ORD-1', transactionId: '1001' },
  },
  PAYMENT_IN_MULTIPLE_SETTLEMENTS: {
    when: 'two settlements list the same payment',
    input: () => {
      const paid = payment('1001', 'ORD-1');
      return {
        ...cleanChain(),
        settlements: [
          settlement('501', [paid]),
          settlement('502', [paid], { settlement_date: '2026-12-22T00:00:00.000Z' }),
        ],
        bankCredits: [credit('B1', 482_500), credit('B2', 482_500, { date: '2026-12-22' })],
      };
    },
    expect: { orderRef: 'ORD-1', transactionId: '1001', relatedIds: ['501', '502'] },
  },
  SETTLEMENT_PENDING: {
    when: 'the settlement date is today',
    input: () => ({
      ...cleanChain(),
      settlements: [settlement('501', [payment('1001', 'ORD-1')], { status: 'pending' })],
      bankCredits: [],
      asOf: TUESDAY,
    }),
    expect: { settlementId: '501' },
  },
  SETTLEMENT_LATE: {
    when: 'the settlement date was yesterday',
    input: () => ({
      ...cleanChain(),
      settlements: [settlement('501', [payment('1001', 'ORD-1')], { status: 'pending' })],
      bankCredits: [],
      asOf: '2026-12-16',
    }),
    expect: { settlementId: '501' },
  },
  SETTLEMENT_FAILED: {
    when: 'Paystack marked the settlement as failed',
    input: () => ({
      ...cleanChain(),
      settlements: [settlement('501', [payment('1001', 'ORD-1')], { status: 'failed' })],
      bankCredits: [],
    }),
    expect: { settlementId: '501' },
  },
  SETTLEMENT_TOTAL_MISMATCH: {
    when: 'the payments add up to less than the settlement says',
    input: () => ({
      ...cleanChain(),
      settlements: [
        settlement('501', [payment('1001', 'ORD-1')], {
          total_processed: 600_000,
          total_amount: 582_500,
          effective_amount: 582_500,
        }),
      ],
      bankCredits: [credit('B1', 582_500)],
    }),
    expect: { settlementId: '501', expectedAmount: 600_000, actualAmount: 500_000 },
  },
  SETTLEMENT_PAYMENT_NOT_SUPPLIED: {
    when: 'the settlement lists a payment that was not exported',
    input: () => {
      const payments = [payment('1001', 'ORD-1'), payment('1002', 'ORD-2')];
      return {
        ...cleanChain(),
        settlements: [settlement('501', payments)],
        bankCredits: [credit('B1', 965_000)],
      };
    },
    expect: { settlementId: '501', relatedIds: ['1002'] },
  },
  SETTLEMENT_NEEDS_REVIEW: {
    when: 'the settlement has a deduction',
    input: () => ({
      ...cleanChain(),
      settlements: [settlement('501', [payment('1001', 'ORD-1')], { deductions: 50_000 })],
    }),
    expect: { settlementId: '501' },
  },
  BANK_CREDIT_NOT_YET_DUE: {
    when: 'the bank still has time to show the credit',
    input: () => ({ ...cleanChain(), bankCredits: [], asOf: '2026-12-18' }),
    expect: { settlementId: '501' },
  },
  BANK_CREDIT_NOT_FOUND: {
    when: 'the bank window has closed with no credit',
    input: () => ({ ...cleanChain(), bankCredits: [], asOf: '2026-12-19' }),
    expect: { settlementId: '501', currency: 'NGN', expectedAmount: 482_500 },
  },
  BANK_CREDIT_AMOUNT_MISMATCH: {
    when: 'the only Paystack credit in the window has a different amount',
    input: () => ({
      ...cleanChain(),
      bankCredits: [credit('B1', 477_500, { narration: 'NIP/Paystack/Payout' })],
      options: { paystackNarration: 'PAYSTACK' },
    }),
    expect: {
      settlementId: '501',
      bankCreditId: 'B1',
      currency: 'NGN',
      expectedAmount: 482_500,
      actualAmount: 477_500,
    },
  },
  AMBIGUOUS_BANK_CREDIT: {
    when: 'two credits could match one settlement',
    input: () => ({
      ...cleanChain(),
      bankCredits: [credit('B1', 482_500), credit('B2', 482_500)],
    }),
    expect: { settlementId: '501', relatedIds: ['B1', 'B2'] },
  },
};

describe('issue codes', () => {
  for (const [code, { when, input, expect }] of Object.entries(CASES)) {
    test(`${code}: ${when}`, () => {
      const { issues } = reconcile(input());
      assert.deepEqual(
        issues.map((issue) => issue.code),
        [code],
      );
      const issue = issues[0]!;
      assert.equal(issue.severity, ISSUE_CODES[code as IssueCode].severity);
      assert.deepEqual({ ...issue, ...expect }, issue);
    });
  }

  test('there are 22 codes, each with a meaning and a next step', () => {
    const entries = Object.values(ISSUE_CODES);
    assert.equal(entries.length, 22);
    for (const { meaning, nextStep } of entries) {
      assert.match(meaning, /^[A-Z].+\.$/);
      assert.match(nextStep, /^[A-Z].+\.$/);
    }
  });

  test('messages are plain sentences with no code or missing values in them', () => {
    for (const { input } of Object.values(CASES)) {
      const { message } = reconcile(input()).issues[0]!;
      assert.match(message, /^[A-Z].+\.$/);
      assert.doesNotMatch(message, /undefined|null|NaN|\[object|_|[{}]/);
    }
  });
});

describe('a clean chain', () => {
  test('reports the order as complete, with no issues', () => {
    const report = reconcile(cleanChain());
    assert.deepEqual(report.issues, []);
    assert.deepEqual(report.stopped, []);
    assert.deepEqual(report.complete, [
      {
        orderRef: 'ORD-1',
        amount: 500_000,
        currency: 'NGN',
        transactionId: '1001',
        settlementId: '501',
        bankCreditId: 'B1',
      },
    ]);
    assert.equal(report.asOf, LONG_AFTER);
    assert.equal(report.bankChecked, true);
  });

  test('reports nothing for empty data', () => {
    const report = reconcile({ orders: [], transactions: [], settlements: [], asOf: MONDAY });
    assert.deepEqual(report.issues, []);
    assert.deepEqual(report.summary.currencies, []);
  });
});
