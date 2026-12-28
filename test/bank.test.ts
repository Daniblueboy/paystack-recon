import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { BankCredit, ReconcileInput, ReconcileOptions, Settlement } from '../src/index.ts';
import { reconcile } from '../src/index.ts';
import { cleanChain, credit, order, payment, settlement, TUESDAY } from './helpers.ts';

/** `count` identical settlements on the same day, each with one order. */
function sameDay(count: number, credits: BankCredit[], extra: Partial<Settlement>[] = []) {
  const payments = Array.from({ length: count }, (_, i) => payment(`100${i}`, `ORD-${i}`));
  return {
    orders: payments.map((p) => order(p.reference)),
    transactions: payments,
    settlements: payments.map((p, i) => settlement(`50${i}`, [p], extra[i] ?? {})),
    bankCredits: credits,
    asOf: '2026-12-28',
  } satisfies ReconcileInput;
}

const summarise = (input: ReconcileInput) =>
  reconcile(input).issues.map((issue) => [issue.code, issue.settlementId]);

describe('matching a settlement to a bank credit', () => {
  const on = (date: string, asOf = '2026-12-28') =>
    reconcile({ ...cleanChain(), bankCredits: [credit('B1', 482_500, { date })], asOf });

  test('accepts a credit from the settlement date to three working days later', () => {
    assert.equal(on(TUESDAY).complete.length, 1);
    assert.equal(on('2026-12-18').complete.length, 1);
    assert.equal(on('2026-12-14').issues[0]?.code, 'BANK_CREDIT_NOT_FOUND');
    assert.equal(on('2026-12-19').issues[0]?.code, 'BANK_CREDIT_NOT_FOUND');
  });

  test('a weekend does not use up the window', () => {
    const base = cleanChain();
    const friday = settlement('501', base.transactions, { settlement_date: '2026-12-18' });
    const arrive = (date: string) =>
      reconcile({ ...base, settlements: [friday], bankCredits: [credit('B1', 482_500, { date })] });
    assert.equal(arrive('2026-12-23').complete.length, 1);
    assert.equal(arrive('2026-12-24').complete.length, 0);
  });

  test('the window can be changed', () => {
    const base = cleanChain();
    const run = (bankDateWindowDays: number) =>
      reconcile({
        ...base,
        bankCredits: [credit('B1', 482_500, { date: '2026-12-16' })],
        options: { bankDateWindowDays },
      }).complete.length;
    assert.equal(run(0), 0);
    assert.equal(run(1), 1);
  });

  test('ignores a credit for the same figure in another currency', () => {
    const base = cleanChain();
    const report = reconcile({
      ...base,
      bankCredits: [credit('B1', 482_500, { currency: 'USD' })],
    });
    assert.equal(report.issues[0]?.code, 'BANK_CREDIT_NOT_FOUND');
  });
});

describe('when more than one match is possible', () => {
  test('one credit and two equal settlements: picks neither', () => {
    const report = reconcile(sameDay(2, [credit('B1', 482_500)]));
    assert.deepEqual(
      report.issues.map((issue) => [issue.code, issue.settlementId, issue.relatedIds]),
      [
        ['AMBIGUOUS_BANK_CREDIT', '500', ['B1']],
        ['AMBIGUOUS_BANK_CREDIT', '501', ['B1']],
      ],
    );
    assert.deepEqual(report.complete, []);
    assert.equal(report.summary.currencies[0]?.bankCreditsMatched.count, 0);
  });

  test('two credits and two equal settlements: picks neither', () => {
    const report = reconcile(sameDay(2, [credit('B1', 482_500), credit('B2', 482_500)]));
    assert.equal(report.issues.length, 2);
    assert.ok(report.issues.every((issue) => issue.code === 'AMBIGUOUS_BANK_CREDIT'));
    assert.deepEqual(report.complete, []);
  });

  test('a credit that may belong to a settlement under review is not given to another', () => {
    const input = sameDay(2, [credit('B1', 482_500)], [{}, { deductions: 1_000 }]);
    assert.deepEqual(summarise(input).sort(), [
      ['AMBIGUOUS_BANK_CREDIT', '500'],
      ['SETTLEMENT_NEEDS_REVIEW', '501'],
    ]);
  });

  test('equal settlements far apart in time are matched to their own credits', () => {
    const input = sameDay(
      2,
      [credit('B1', 482_500), credit('B2', 482_500, { date: '2026-12-22' })],
      [{}, { settlement_date: '2026-12-22' }],
    );
    const { complete, issues } = reconcile(input);
    assert.deepEqual(issues, []);
    assert.deepEqual(
      complete.map((o) => [o.settlementId, o.bankCreditId]),
      [
        ['500', 'B1'],
        ['501', 'B2'],
      ],
    );
  });
});

describe('a credit with a different amount', () => {
  const short = (id: string, amount = 477_500) =>
    credit(id, amount, { narration: 'PAYSTACK PAYOUT' });
  const run = (
    bankCredits: BankCredit[],
    options: ReconcileOptions = { paystackNarration: 'paystack' },
    asOf = '2026-12-28',
  ) => reconcile({ ...cleanChain(), bankCredits, options, asOf }).issues.map((issue) => issue.code);

  test('is only recognised when the user says how Paystack credits look', () => {
    assert.deepEqual(run([short('B1')]), ['BANK_CREDIT_AMOUNT_MISMATCH']);
    assert.deepEqual(run([short('B1')], {}), ['BANK_CREDIT_NOT_FOUND']);
  });

  test('is not blamed while the right credit could still arrive', () => {
    const options = { paystackNarration: 'PAYSTACK' };
    assert.deepEqual(run([short('B1')], options, '2026-12-18'), ['BANK_CREDIT_NOT_YET_DUE']);
  });

  test('is not guessed when two credits are left over', () => {
    assert.deepEqual(run([short('B1'), short('B2', 300_000)]), ['BANK_CREDIT_NOT_FOUND']);
  });

  test('is not guessed when two settlements are left over', () => {
    const input = {
      ...sameDay(2, [short('B1')]),
      options: { paystackNarration: 'PAYSTACK' },
    };
    assert.deepEqual(summarise(input), [
      ['BANK_CREDIT_NOT_FOUND', '500'],
      ['BANK_CREDIT_NOT_FOUND', '501'],
    ]);
  });

  test('is not guessed when it may belong to a settlement under review', () => {
    const input = {
      ...sameDay(2, [short('B1')], [{}, { deductions: 5_000 }]),
      options: { paystackNarration: 'PAYSTACK' },
    };
    assert.deepEqual(summarise(input).sort(), [
      ['BANK_CREDIT_NOT_FOUND', '500'],
      ['SETTLEMENT_NEEDS_REVIEW', '501'],
    ]);
  });

  test('is not guessed when a settlement under review has another possible credit', () => {
    const clear = payment('1001', 'ORD-1');
    const unclear = payment('1002', 'ORD-2', { amount: 300_000, fees: 0 });
    const input = {
      orders: [order('ORD-1'), order('ORD-2', { amount: 300_000 })],
      transactions: [clear, unclear],
      settlements: [settlement('501', [clear]), settlement('502', [unclear], { deductions: 9 })],
      bankCredits: [short('B1'), short('B2', 300_000)],
      options: { paystackNarration: 'PAYSTACK' },
      asOf: '2026-12-28',
    };
    assert.deepEqual(summarise(input), [
      ['BANK_CREDIT_NOT_FOUND', '501'],
      ['SETTLEMENT_NEEDS_REVIEW', '502'],
    ]);
  });

  test('a missing credit says when only credits with the Paystack text were searched', () => {
    const messageWith = (options: ReconcileOptions) => {
      const report = reconcile({ ...cleanChain(), bankCredits: [], options });
      return report.issues[0]!.message;
    };
    assert.match(
      messageWith({ paystackNarration: 'Paystack Ltd' }),
      /Only credits with "Paystack Ltd" in the description were searched\.$/,
    );
    assert.doesNotMatch(messageWith({}), /description/);
  });

  test('an equal credit without the Paystack text is not accepted', () => {
    const rent = credit('B1', 482_500, { narration: 'TRANSFER FROM TENANT' });
    assert.deepEqual(run([rent]), ['BANK_CREDIT_NOT_FOUND']);
    assert.deepEqual(run([rent], {}), []);
  });
});
