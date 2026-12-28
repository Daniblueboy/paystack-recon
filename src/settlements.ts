import type { IssueCode } from './codes.ts';
import { formatDay } from './dates.ts';
import type { CheckedInput, CheckedPayment, CheckedSettlement } from './input.ts';
import { createIssue, listInWords } from './issues.ts';
import { add, formatMoney } from './money.ts';
import type { Issue } from './types.ts';

/** What the bank step may do with a settlement. */
export type Payout =
  /** Paystack says it paid exactly this amount. */
  | { kind: 'known'; amount: number }
  /** Paystack may have paid one of these amounts, so none of them can be matched safely. */
  | { kind: 'uncertain'; amounts: number[] }
  /** Paystack has not paid it, so there is nothing to look for. */
  | { kind: 'none' };

export interface SettlementResult {
  settlement: CheckedSettlement;
  payout: Payout;
  /** The first issue that stops the orders in this settlement from being complete. */
  stoppedBy: IssueCode | null;
}

/** Checks each settlement's status, and that a paid settlement adds up. */
export function checkSettlements(
  input: CheckedInput,
  payments: ReadonlyMap<string, CheckedPayment>,
  issues: Issue[],
): SettlementResult[] {
  return input.settlements.map((settlement) => {
    const found = checkSettlement(settlement, input, payments);
    issues.push(...found.issues);
    return { settlement, payout: found.payout, stoppedBy: found.issues[0]?.code ?? null };
  });
}

function checkSettlement(
  settlement: CheckedSettlement,
  input: CheckedInput,
  payments: ReadonlyMap<string, CheckedPayment>,
): { issues: Issue[]; payout: Payout } {
  const { id, status, currency, total } = settlement;
  const name = `Settlement ${id} (${formatMoney(total, currency)})`;
  const settlementId = id;

  switch (status) {
    case 'pending': {
      const due = input.calendar.add(settlement.day, 0);
      const issue =
        input.asOf > due
          ? createIssue(
              'SETTLEMENT_LATE',
              `${name} was due on ${formatDay(due)}, but Paystack still shows it as pending.`,
              { settlementId },
            )
          : createIssue(
              'SETTLEMENT_PENDING',
              `${name} is on its way. Paystack should pay it by ${formatDay(due)}.`,
              { settlementId },
            );
      return { issues: [issue], payout: { kind: 'none' } };
    }

    case 'failed': {
      const message = `${name}, dated ${formatDay(settlement.day)}, failed. Paystack did not pay it.`;
      return {
        issues: [createIssue('SETTLEMENT_FAILED', message, { settlementId })],
        payout: { kind: 'none' },
      };
    }

    case 'success':
      return checkPaidSettlement(settlement, name, payments);

    default: {
      const message = `${name} has the status "${status}", which this tool does not recognise. Its bank credit was not checked.`;
      return {
        issues: [createIssue('SETTLEMENT_NEEDS_REVIEW', message, { settlementId })],
        payout: uncertainPayout(settlement),
      };
    }
  }
}

function uncertainPayout({ total, effective }: CheckedSettlement): Payout {
  const amounts = new Set([total, effective ?? total].filter((amount) => amount > 0));
  return { kind: 'uncertain', amounts: [...amounts] };
}

function checkPaidSettlement(
  settlement: CheckedSettlement,
  name: string,
  payments: ReadonlyMap<string, CheckedPayment>,
): { issues: Issue[]; payout: Payout } {
  const { id: settlementId, currency, total, effective } = settlement;
  const issues: Issue[] = [];
  const money = (amount: number) => formatMoney(amount, currency);

  const missing = settlement.paymentIds.filter((id) => !payments.has(id));
  const listed = settlement.paymentIds.flatMap((id) => payments.get(id) ?? []);

  if (missing.length > 0) {
    const [count, verb] =
      missing.length === 1 ? ['1 payment', 'is'] : [`${missing.length} payments`, 'are'];
    issues.push(
      createIssue(
        'SETTLEMENT_PAYMENT_NOT_SUPPLIED',
        `${name} lists ${count} that ${verb} not in your payments file: ${listInWords(missing)}.`,
        { settlementId, relatedIds: missing },
      ),
    );
  }

  // Reasons Paystack's documents do not explain well enough to say what was paid.
  const payoutDoubts: string[] = [];
  if (settlement.hasDeductions) payoutDoubts.push('it has deductions');
  if (effective !== null && effective !== total) {
    payoutDoubts.push(`Paystack gives two payout figures, ${money(total)} and ${money(effective)}`);
  }
  if (total <= 0) payoutDoubts.push('it does not pay anything out');

  // Reasons the contents cannot be trusted, even though the payout figure is clear.
  const contentDoubts: string[] = [];
  const otherCurrencies = listed.filter((p) => p.currency !== currency);
  if (otherCurrencies.length > 0) contentDoubts.push('it includes payments in another currency');
  const unpaid = listed.filter((p) => p.status !== 'success' && p.status !== 'reversed');
  if (unpaid.length > 0) {
    contentDoubts.push(
      `it includes payment ${listInWords(unpaid.map((p) => p.id))}, which did not succeed`,
    );
  }

  const canAddUp = missing.length === 0 && otherCurrencies.length === 0;
  const gap = findGap(settlement, canAddUp ? listed : null);
  if (gap) {
    const possibleReasons = [
      ...(listed.some((p) => p.isSplit) ? ['a split payment'] : []),
      ...(listed.some((p) => p.status === 'reversed') ? ['a refund or chargeback'] : []),
      ...(listed.some((p) => p.status === 'success' && p.fees === null) ? ['a missing fee'] : []),
      ...(missing.length > 0 ? ['the payments missing from your file'] : []),
    ];
    if (possibleReasons.length > 0) {
      contentDoubts.push(
        `its figures do not add up, which may be because of ${listInWords(possibleReasons, 4)}`,
      );
    } else if (payoutDoubts.length === 0 && contentDoubts.length === 0) {
      const { what, expected, actual } = gap;
      issues.push(
        createIssue(
          'SETTLEMENT_TOTAL_MISMATCH',
          `${name} does not add up. ${what(money(expected), money(actual))}.`,
          { settlementId, currency, expectedAmount: expected, actualAmount: actual },
        ),
      );
    }
  }

  const doubts = [...payoutDoubts, ...contentDoubts];
  if (doubts.length > 0) {
    const bankNote = payoutDoubts.length > 0 ? ' Its bank credit was not checked.' : '';
    issues.push(
      createIssue(
        'SETTLEMENT_NEEDS_REVIEW',
        `${name} needs a closer look, because ${listInWords(doubts, 5)}.${bankNote}`,
        { settlementId },
      ),
    );
  }

  return {
    issues,
    payout:
      payoutDoubts.length > 0 ? uncertainPayout(settlement) : { kind: 'known', amount: total },
  };
}

interface Gap {
  expected: number;
  actual: number;
  what: (expected: string, actual: string) => string;
}

/** Finds the first figure that does not add up. Pass null when the contents are incomplete. */
function findGap(settlement: CheckedSettlement, contents: CheckedPayment[] | null): Gap | null {
  const { processed, fees, total } = settlement;
  if (contents) {
    const paid = contents.reduce((sum, p) => add(sum, p.amount), 0);
    if (paid !== processed) {
      return {
        expected: processed,
        actual: paid,
        what: (expected, actual) =>
          `Paystack says it collected ${expected}, but the payments listed come to ${actual}`,
      };
    }
    const charged = contents.reduce((sum, p) => add(sum, p.fees ?? 0), 0);
    if (charged !== fees) {
      return {
        expected: fees,
        actual: charged,
        what: (expected, actual) =>
          `Paystack says the fees were ${expected}, but the payments listed show ${actual}`,
      };
    }
  }
  if (processed - fees !== total) {
    return {
      expected: processed - fees,
      actual: total,
      what: (expected, actual) =>
        `After fees it should pay ${expected}, but Paystack gives the payout as ${actual}`,
    };
  }
  return null;
}
