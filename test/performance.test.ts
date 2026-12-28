import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Transaction } from '../src/index.ts';
import { reconcile } from '../src/index.ts';
import { credit, order, payment, settlement } from './helpers.ts';

test('checks 50,000 payments in a few seconds', (t) => {
  const days = ['14', '15', '16', '17', '18', '21', '22', '23'];
  const transactions = Array.from({ length: 50_000 }, (_, i): Transaction => {
    const day = days[i % days.length]!;
    return payment(String(4_000_000_000_000_000_000n + BigInt(i)), `ORD-${i}`, {
      amount: 100_000 + i,
      fees: 1_500,
      paid_at: `2026-12-${day}T10:00:00Z`,
    });
  });

  const settlements = [];
  for (let start = 0; start < transactions.length; start += 250) {
    settlements.push(settlement(String(start), transactions.slice(start, start + 250)));
  }

  const start = performance.now();
  const report = reconcile({
    orders: transactions.map((p) => order(p.reference, { amount: p.amount })),
    transactions,
    settlements,
    bankCredits: settlements.map((s, i) => credit(`B${i}`, s.total_amount)),
    asOf: '2026-12-28',
  });
  const took = performance.now() - start;

  t.diagnostic(
    `50,000 orders and payments, ${settlements.length} settlements: ${took.toFixed(0)} ms`,
  );
  assert.equal(report.complete.length, 50_000);
  assert.deepEqual(report.issues, []);
  // A generous limit that only fails if the work stops growing in line with the data.
  assert.ok(took < 10_000, `took ${took.toFixed(0)} ms`);
});
