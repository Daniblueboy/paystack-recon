import type { BankCredit, Order, ReconcileInput, Settlement, Transaction } from '../src/index.ts';

// All data here is invented. 14 December 2026 is a Monday.
export const MONDAY = '2026-12-14';
export const TUESDAY = '2026-12-15';
export const LONG_AFTER = '2026-12-28';

export function order(reference: string, extra: Partial<Order> = {}): Order {
  return { reference, amount: 500_000, currency: 'NGN', ...extra };
}

export function payment(
  id: string | number,
  reference: string,
  extra: Partial<Transaction> = {},
): Transaction {
  return {
    id,
    reference,
    status: 'success',
    amount: 500_000,
    fees: 17_500,
    currency: 'NGN',
    paid_at: `${MONDAY}T10:00:00.000Z`,
    ...extra,
  };
}

/** A settlement whose totals are worked out from the payments given. */
export function settlement(
  id: string | number,
  payments: readonly Transaction[],
  extra: Partial<Settlement> = {},
): Settlement {
  const processed = payments.reduce((sum, p) => sum + p.amount, 0);
  const fees = payments.reduce((sum, p) => sum + (p.fees ?? 0), 0);
  return {
    id,
    status: 'success',
    currency: 'NGN',
    total_processed: processed,
    total_fees: fees,
    total_amount: processed - fees,
    effective_amount: processed - fees,
    deductions: null,
    settlement_date: `${TUESDAY}T00:00:00.000Z`,
    transactionIds: payments.map((p) => p.id),
    ...extra,
  };
}

export function credit(
  id: string | number,
  amount: number,
  extra: Partial<BankCredit> = {},
): BankCredit {
  return { id, amount, currency: 'NGN', date: TUESDAY, ...extra };
}

/** One order, paid on Monday, settled on Tuesday and in the bank the same day. */
export function cleanChain(): ReconcileInput & { bankCredits: readonly BankCredit[] } {
  const paid = payment('1001', 'ORD-1');
  return {
    orders: [order('ORD-1')],
    transactions: [paid],
    settlements: [settlement('501', [paid])],
    bankCredits: [credit('B1', 482_500)],
    asOf: LONG_AFTER,
  };
}
