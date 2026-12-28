import type { IssueCode } from './codes.ts';
import type { Day } from './dates.ts';
import { formatDay } from './dates.ts';
import type { CheckedCredit, CheckedInput, CheckedSettlement } from './input.ts';
import { createIssue, listInWords } from './issues.ts';
import { formatMoney } from './money.ts';
import type { SettlementResult } from './settlements.ts';
import { compareIds, groupBy } from './sort.ts';
import type { Issue } from './types.ts';

export type BankResult = { credit: CheckedCredit } | { stoppedBy: IssueCode };

interface Claim {
  settlement: CheckedSettlement;
  windowEnd: Day;
  /** False when the payout figure is in doubt, so this claim can block a match but not win one. */
  canMatch: boolean;
  candidates: CheckedCredit[];
}

/**
 * Matches settlements to bank credits by currency, exact amount and date. A match is only
 * made when the settlement and the credit are each other's only possibility.
 */
export function matchBankCredits(
  input: CheckedInput,
  allCredits: readonly CheckedCredit[],
  results: readonly SettlementResult[],
  issues: Issue[],
): Map<string, BankResult> {
  const { paystackNarration } = input;
  const credits =
    paystackNarration === null
      ? allCredits
      : allCredits.filter((credit) => credit.narration.includes(paystackNarration.toLowerCase()));

  const byAmount = groupBy(credits, (credit) => `${credit.currency} ${credit.amount}`);
  const claims = results.flatMap(({ settlement, payout }): Claim[] => {
    if (payout.kind === 'none') return [];
    const windowEnd = input.calendar.add(settlement.day, input.bankWindowDays);
    const amounts = payout.kind === 'known' ? [payout.amount] : payout.amounts;
    const candidates = amounts
      .flatMap((amount) => byAmount.get(`${settlement.currency} ${amount}`) ?? [])
      .filter((credit) => isInWindow(credit, settlement, windowEnd))
      .sort((a, b) => compareIds(a.id, b.id));
    return [{ settlement, windowEnd, canMatch: payout.kind === 'known', candidates }];
  });

  const claimsByCredit = new Map<string, Claim[]>();
  for (const claim of claims) {
    for (const { id } of claim.candidates) {
      const sharing = claimsByCredit.get(id);
      if (sharing) sharing.push(claim);
      else claimsByCredit.set(id, [claim]);
    }
  }

  const matched = new Map<string, BankResult>();
  const unmatched: Claim[] = [];
  const stop = (claim: Claim, issue: Issue) => {
    issues.push(issue);
    matched.set(claim.settlement.id, { stoppedBy: issue.code });
  };

  for (const claim of claims) {
    if (!claim.canMatch) continue;
    const [first, ...others] = claim.candidates;
    if (!first) {
      unmatched.push(claim);
    } else if (others.length === 0 && claimsByCredit.get(first.id)!.length === 1) {
      matched.set(claim.settlement.id, { credit: first });
    } else {
      stop(claim, describeAmbiguity(claim, claimsByCredit));
    }
  }

  // Only a credit that carries the Paystack text can be called a Paystack credit with the
  // wrong amount. Without that text, any customer transfer could be blamed.
  const leftOver =
    paystackNarration === null ? [] : credits.filter((credit) => !claimsByCredit.has(credit.id));
  const rivals = claims.filter((claim) => !claim.canMatch || claim.candidates.length === 0);

  for (const claim of unmatched) {
    stop(claim, describeMissing(claim, input, leftOver, rivals));
  }
  return matched;
}

function isInWindow(credit: CheckedCredit, settlement: CheckedSettlement, windowEnd: Day): boolean {
  return credit.day >= settlement.day && credit.day <= windowEnd;
}

function describeAmbiguity(claim: Claim, claimsByCredit: ReadonlyMap<string, Claim[]>): Issue {
  const { settlement, candidates } = claim;
  const name = `Settlement ${settlement.id} (${formatMoney(settlement.total, settlement.currency)})`;
  const creditIds = candidates.map((credit) => credit.id);
  const otherIds = [
    ...new Set(creditIds.flatMap((id) => claimsByCredit.get(id)!.map((c) => c.settlement.id))),
  ]
    .filter((id) => id !== settlement.id)
    .sort(compareIds);

  const could =
    creditIds.length === 1
      ? `${name} could match bank credit ${creditIds[0]}`
      : `${name} could match any of ${creditIds.length} bank credits: ${listInWords(creditIds)}`;
  const rivals =
    otherIds.length === 0
      ? ''
      : `, but so could ${otherIds.length === 1 ? 'settlement' : 'settlements'} ${listInWords(otherIds)}`;
  return createIssue('AMBIGUOUS_BANK_CREDIT', `${could}${rivals}. None was picked.`, {
    settlementId: settlement.id,
    relatedIds: creditIds,
  });
}

function describeMissing(
  { settlement, windowEnd }: Claim,
  input: CheckedInput,
  leftOver: readonly CheckedCredit[],
  rivals: readonly Claim[],
): Issue {
  const { id: settlementId, currency, total, day } = settlement;
  const name = `Settlement ${settlementId} (${formatMoney(total, currency)})`;

  if (input.asOf <= windowEnd) {
    return createIssue(
      'BANK_CREDIT_NOT_YET_DUE',
      `${name} was paid by Paystack. Your bank should show it by ${formatDay(windowEnd)}.`,
      { settlementId },
    );
  }

  const nearby = leftOver.filter(
    (credit) => credit.currency === currency && isInWindow(credit, settlement, windowEnd),
  );
  const [credit] = nearby;
  if (credit && nearby.length === 1) {
    const claimants = rivals.filter(
      (rival) =>
        rival.settlement.currency === currency &&
        isInWindow(credit, rival.settlement, rival.windowEnd),
    );
    if (claimants.length === 1) {
      return createIssue(
        'BANK_CREDIT_AMOUNT_MISMATCH',
        `${name} was paid by Paystack, but bank credit ${credit.id} on ${formatDay(credit.day)} is for ${formatMoney(credit.amount, currency)}.`,
        {
          settlementId,
          bankCreditId: credit.id,
          currency,
          expectedAmount: total,
          actualAmount: credit.amount,
        },
      );
    }
  }

  // A wrong Paystack text makes every credit look missing, so say what was searched for.
  const searched =
    input.paystackNarration === null
      ? ''
      : ` Only credits with "${input.paystackNarration}" in the description were searched.`;
  return createIssue(
    'BANK_CREDIT_NOT_FOUND',
    `${name} was paid by Paystack, but no single bank credit for that amount was found from ${formatDay(day)} to ${formatDay(windowEnd)}.${searched}`,
    { settlementId, currency, expectedAmount: total },
  );
}
