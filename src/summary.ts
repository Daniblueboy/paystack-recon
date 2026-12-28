import type { BankResult } from './bank.ts';
import type { CheckedInput } from './input.ts';
import { add } from './money.ts';
import type { CountAndTotal, CurrencySummary, Report, Summary } from './types.ts';

/** Counts and totals, kept separate for each currency. */
export function summarise(
  input: CheckedInput,
  found: Pick<Report, 'complete' | 'stopped' | 'issues'> & {
    bankResults: ReadonlyMap<string, BankResult> | null;
  },
): Summary {
  const currencies = new Map<string, CurrencySummary>();
  type Total = Exclude<keyof CurrencySummary, 'currency'>;

  const count = (total: Total, item: { currency: string; amount: number }) => {
    let summary = currencies.get(item.currency);
    if (!summary) {
      const none = (): CountAndTotal => ({ count: 0, amount: 0 });
      summary = {
        currency: item.currency,
        orders: none(),
        complete: none(),
        waiting: none(),
        needsAttention: none(),
        payments: none(),
        settlementsPaid: none(),
        bankCreditsMatched: none(),
      };
      currencies.set(item.currency, summary);
    }
    summary[total].count++;
    summary[total].amount = add(summary[total].amount, item.amount);
  };

  for (const order of input.orders) count('orders', order);
  for (const order of found.complete) count('complete', order);
  for (const order of found.stopped) {
    count(order.severity === 'info' ? 'waiting' : 'needsAttention', order);
  }
  for (const payment of input.payments) {
    if (payment.status === 'success') count('payments', payment);
  }
  for (const { status, currency, total } of input.settlements) {
    if (status === 'success') count('settlementsPaid', { currency, amount: total });
  }
  for (const result of found.bankResults?.values() ?? []) {
    if ('credit' in result) count('bankCreditsMatched', result.credit);
  }

  const issues = { problem: 0, review: 0, info: 0 };
  for (const { severity } of found.issues) issues[severity]++;

  return {
    issues,
    currencies: [...currencies.values()].sort((a, b) => (a.currency < b.currency ? -1 : 1)),
  };
}
