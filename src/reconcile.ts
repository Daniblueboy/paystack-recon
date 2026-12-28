import type { BankResult } from './bank.ts';
import { matchBankCredits } from './bank.ts';
import type { IssueCode } from './codes.ts';
import { ISSUE_CODES } from './codes.ts';
import { formatDay } from './dates.ts';
import type { CheckedInput, CheckedOrder, CheckedPayment } from './input.ts';
import { checkInput } from './input.ts';
import { compareIssues, createIssue, listInWords } from './issues.ts';
import { formatMoney } from './money.ts';
import type { SettlementResult } from './settlements.ts';
import { checkSettlements } from './settlements.ts';
import { compareIds, groupBy } from './sort.ts';
import { summarise } from './summary.ts';
import type { CompleteOrder, Issue, ReconcileInput, Report, StoppedOrder } from './types.ts';

// https://paystack.com/docs/payments/verify-payments/, read on 28 December 2026.
const KNOWN_PAYMENT_STATUSES = new Set([
  'abandoned',
  'failed',
  'ongoing',
  'pending',
  'processing',
  'queued',
  'reversed',
  'success',
]);

/**
 * Traces every order to its payment, settlement and bank credit, and reports where any of
 * them stopped. It reads nothing but its input, so the same data always gives the same report.
 *
 * @throws {InputError} when the data cannot be trusted. Nothing is checked in that case.
 */
export function reconcile(input: ReconcileInput): Report {
  const checked = checkInput(input);
  const issues: Issue[] = [];

  const chain: Chain = {
    ordersByReference: groupBy(checked.orders, (order) => order.reference),
    paymentsByReference: groupBy(checked.payments, (payment) => payment.reference),
    settlementsByPayment: new Map(),
    stoppedPayments: new Map(),
    bankResults: null,
    ordersWithFeeAdded: 0,
  };

  const paymentsById = new Map(checked.payments.map((payment) => [payment.id, payment]));
  const settlements = checkSettlements(checked, paymentsById, issues);
  for (const result of settlements) {
    for (const paymentId of result.settlement.paymentIds) {
      const list = chain.settlementsByPayment.get(paymentId);
      if (list) list.push(result);
      else chain.settlementsByPayment.set(paymentId, [result]);
    }
  }

  if (checked.credits) {
    chain.bankResults = matchBankCredits(checked, checked.credits, settlements, issues);
  }

  checkPayments(checked, chain, issues);
  checkDuplicates(chain, issues);

  const complete: CompleteOrder[] = [];
  const stopped: StoppedOrder[] = [];
  for (const order of checked.orders) {
    const result = traceOrder(order, chain, issues);
    if ('reason' in result) stopped.push(result);
    else complete.push(result);
  }

  const byOrder = (a: CompleteOrder | StoppedOrder, b: CompleteOrder | StoppedOrder) =>
    compareIds(a.orderRef, b.orderRef) || a.amount - b.amount || compareIds(a.currency, b.currency);
  complete.sort(byOrder);
  stopped.sort(byOrder);
  issues.sort(compareIssues);

  return {
    asOf: checked.asOfText,
    bankChecked: checked.credits !== null,
    summary: summarise(checked, { complete, stopped, issues, bankResults: chain.bankResults }),
    complete,
    stopped,
    issues,
    notes: [
      ...(checked.credits
        ? []
        : [
            'No bank credits were supplied, so the bank step was not checked. Orders are traced to settlement only.',
          ]),
      ...checked.notes,
      ...describeAddedFees(chain.ordersWithFeeAdded),
    ],
  };
}

interface Chain {
  ordersByReference: Map<string, CheckedOrder[]>;
  paymentsByReference: Map<string, CheckedPayment[]>;
  settlementsByPayment: Map<string, SettlementResult[]>;
  /** Successful payments that are not in exactly one settlement, by payment ID. */
  stoppedPayments: Map<string, IssueCode>;
  /** Null when the bank step was not checked. */
  bankResults: Map<string, BankResult> | null;
  /** Orders where the customer paid the Paystack fee as well as the order total. */
  ordersWithFeeAdded: number;
}

/** Checks every payment on its own, whether or not an order goes with it. */
function checkPayments(input: CheckedInput, chain: Chain, issues: Issue[]): void {
  let outsidePeriod = 0;
  for (const payment of input.payments) {
    const { id: transactionId, reference, status, amount, currency } = payment;
    const hasOrder = chain.ordersByReference.has(reference);
    const details = { ...(hasOrder && { orderRef: reference }), transactionId };
    const name = `Payment ${transactionId} for ${hasOrder ? 'order' : 'reference'} ${reference} (${formatMoney(amount, currency)})`;

    if (!KNOWN_PAYMENT_STATUSES.has(status)) {
      const message = `${name} has the status "${status}", which this tool does not recognise.`;
      issues.push(createIssue('PAYMENT_STATUS_UNKNOWN', message, details));
      continue;
    }
    if (status === 'reversed') {
      const message = `${name} was refunded or charged back, so the money went back to the customer.`;
      issues.push(createIssue('PAYMENT_REVERSED', message, details));
      continue;
    }
    if (status !== 'success') continue;

    // Input checks guarantee a payment date for every successful payment.
    const paidDay = payment.paidDay!;
    if (!hasOrder && (paidDay < input.ordersFrom || paidDay > input.ordersTo)) {
      outsidePeriod++;
    } else if (!hasOrder) {
      const message = `A customer paid ${formatMoney(amount, currency)} on ${formatDay(paidDay)} with reference ${reference} (payment ${transactionId}), but no order has that reference.`;
      issues.push(createIssue('PAYMENT_WITHOUT_ORDER', message, details));
    }

    const issue = checkSettled(payment, name, details, input, chain);
    if (issue) {
      issues.push(issue);
      chain.stoppedPayments.set(transactionId, issue.code);
    }
  }

  if (outsidePeriod > 0) {
    const [payments, were] = outsidePeriod === 1 ? ['payment', 'was'] : ['payments', 'were'];
    input.notes.push(
      `${outsidePeriod} ${payments} with no order ${were} made outside the dates your orders cover, so ${outsidePeriod === 1 ? 'it was' : 'they were'} not reported.`,
    );
  }
}

/** A successful payment should be in exactly one settlement once its payout is due. */
function checkSettled(
  payment: CheckedPayment,
  name: string,
  details: Pick<Issue, 'orderRef' | 'transactionId'>,
  input: CheckedInput,
  chain: Chain,
): Issue | null {
  const settlements = (chain.settlementsByPayment.get(payment.id) ?? [])
    .map(({ settlement }) => settlement)
    .sort((a, b) => compareIds(a.id, b.id));

  if (settlements.length === 1) return null;
  if (settlements.length > 1) {
    const names = settlements.map(({ id, status }) => `${id} (${status})`);
    return createIssue(
      'PAYMENT_IN_MULTIPLE_SETTLEMENTS',
      `${name} is listed in ${settlements.length} settlements: ${listInWords(names)}.`,
      { ...details, relatedIds: settlements.map(({ id }) => id) },
    );
  }

  // Input checks guarantee both of these for a successful payment.
  const paidDay = payment.paidDay!;
  const due = input.calendar.add(paidDay, input.settlementWorkingDays.get(payment.currency)!);
  return input.asOf > due
    ? createIssue(
        'PAYMENT_SETTLEMENT_LATE',
        `${name} was made on ${formatDay(paidDay)} and should have been paid out by ${formatDay(due)}, but it is in no settlement.`,
        details,
      )
    : createIssue(
        'PAYMENT_NOT_YET_SETTLED',
        `${name} was made on ${formatDay(paidDay)}. Paystack should pay it out by ${formatDay(due)}.`,
        details,
      );
}

function checkDuplicates(chain: Chain, issues: Issue[]): void {
  for (const [reference, orders] of chain.ordersByReference) {
    if (orders.length < 2) continue;
    const message = `Reference ${reference} is on ${orders.length} orders, so its payment cannot be tied to one of them.`;
    issues.push(createIssue('DUPLICATE_ORDER_REFERENCE', message, { orderRef: reference }));
  }

  for (const [reference, payments] of chain.paymentsByReference) {
    const ids = payments
      .filter(isSuccessful)
      .map((payment) => payment.id)
      .sort(compareIds);
    if (ids.length < 2) continue;
    const message = `Reference ${reference} was paid ${ids.length} times, by payments ${listInWords(ids)}.`;
    issues.push(
      createIssue('DUPLICATE_PAYMENT_REFERENCE', message, {
        ...(chain.ordersByReference.has(reference) && { orderRef: reference }),
        relatedIds: ids,
      }),
    );
  }
}

const isSuccessful = (payment: CheckedPayment) => payment.status === 'success';

/** Follows one order along the chain, and stops at the first thing that is not settled. */
function traceOrder(
  order: CheckedOrder,
  chain: Chain,
  issues: Issue[],
): CompleteOrder | StoppedOrder {
  const { reference: orderRef, amount, currency } = order;
  const stop = (
    stoppedAt: StoppedOrder['stoppedAt'],
    reason: IssueCode,
    found: Pick<StoppedOrder, 'transactionId' | 'settlementId'> = {},
  ): StoppedOrder => ({
    orderRef,
    amount,
    currency,
    stoppedAt,
    reason,
    severity: ISSUE_CODES[reason].severity,
    ...found,
  });

  if (chain.ordersByReference.get(orderRef)!.length > 1) {
    return stop('payment', 'DUPLICATE_ORDER_REFERENCE');
  }

  const attempts = chain.paymentsByReference.get(orderRef) ?? [];
  const successful = attempts.filter(isSuccessful);
  if (successful.length > 1) return stop('payment', 'DUPLICATE_PAYMENT_REFERENCE');

  const [payment] = successful;
  if (!payment) return stopUnpaidOrder(order, attempts, issues, stop);

  const transactionId = payment.id;
  const mismatch = compareWithPayment(order, payment);
  if (mismatch && isFeeAdded(order, payment)) {
    chain.ordersWithFeeAdded++;
  } else if (mismatch) {
    issues.push(mismatch);
    return stop('payment', mismatch.code, { transactionId });
  }

  const stoppedPayment = chain.stoppedPayments.get(transactionId);
  if (stoppedPayment) return stop('settlement', stoppedPayment, { transactionId });

  const { settlement, stoppedBy } = chain.settlementsByPayment.get(transactionId)![0]!;
  const settlementId = settlement.id;
  if (stoppedBy) return stop('settlement', stoppedBy, { transactionId, settlementId });

  const traced = { orderRef, amount, currency, transactionId, settlementId };
  if (!chain.bankResults) return traced;

  const bank = chain.bankResults.get(settlementId)!;
  return 'credit' in bank
    ? { ...traced, bankCreditId: bank.credit.id }
    : stop('bank', bank.stoppedBy, { transactionId, settlementId });
}

function stopUnpaidOrder(
  order: CheckedOrder,
  attempts: readonly CheckedPayment[],
  issues: Issue[],
  stop: (
    at: 'payment',
    reason: IssueCode,
    found?: Pick<StoppedOrder, 'transactionId'>,
  ) => StoppedOrder,
): StoppedOrder {
  const when = order.paidDay === null ? '' : ` on ${formatDay(order.paidDay)}`;
  const name = `Order ${order.reference} (${formatMoney(order.amount, order.currency)}) is marked as paid${when}`;

  // A reversal or an unknown status already has its own issue, and says more than "not paid".
  const byId = [...attempts].sort((a, b) => compareIds(a.id, b.id));
  const reversed = byId.find((payment) => payment.status === 'reversed');
  if (reversed) return stop('payment', 'PAYMENT_REVERSED', { transactionId: reversed.id });
  const unknown = byId.find((payment) => !KNOWN_PAYMENT_STATUSES.has(payment.status));
  if (unknown) return stop('payment', 'PAYMENT_STATUS_UNKNOWN', { transactionId: unknown.id });

  const [attempt] = byId;
  if (!attempt) {
    const message = `${name}, but no Paystack payment has that reference.`;
    issues.push(createIssue('ORDER_PAYMENT_NOT_FOUND', message, { orderRef: order.reference }));
    return stop('payment', 'ORDER_PAYMENT_NOT_FOUND');
  }

  const message = `${name}, but its Paystack payment ${attempt.id} did not succeed. Its status is "${attempt.status}".`;
  const details = { orderRef: order.reference, transactionId: attempt.id };
  issues.push(createIssue('ORDER_PAYMENT_NOT_SUCCESSFUL', message, details));
  return stop('payment', 'ORDER_PAYMENT_NOT_SUCCESSFUL', { transactionId: attempt.id });
}

/**
 * Whether the customer paid the order total plus Paystack's fee, so the shop gets the total in full.
 * Paystack does this when "Pass fees to customers" is on. Shops that add the fee themselves can end
 * up one subunit over, because the formula Paystack gives them adds 0.01 for rounding.
 * See https://support.paystack.com/en/articles/2130306
 */
function isFeeAdded(order: CheckedOrder, payment: CheckedPayment): boolean {
  if (order.currency !== payment.currency || !payment.fees) return false;
  const extra = payment.amount - payment.fees - order.amount;
  return extra === 0 || extra === 1;
}

function describeAddedFees(orders: number): string[] {
  if (orders === 0) return [];
  const subject = orders === 1 ? '1 order was' : `${orders} orders were`;
  return [
    `${subject} paid with Paystack's fee added on top, so the customer paid more than the order total. This is not reported as a problem.`,
  ];
}

function compareWithPayment(order: CheckedOrder, payment: CheckedPayment): Issue | null {
  const details = { orderRef: order.reference, transactionId: payment.id };
  const ordered = formatMoney(order.amount, order.currency);
  const paid = formatMoney(payment.amount, payment.currency);

  if (order.currency !== payment.currency) {
    const message = `Order ${order.reference} is for ${ordered}, but the customer paid ${paid}. The currencies are different.`;
    return createIssue('ORDER_CURRENCY_MISMATCH', message, details);
  }
  if (order.amount !== payment.amount) {
    const gap = formatMoney(Math.abs(order.amount - payment.amount), order.currency);
    const direction = payment.amount < order.amount ? 'less' : 'more';
    const message = `Order ${order.reference} is for ${ordered}, but the customer paid ${paid}. That is ${gap} ${direction}.`;
    return createIssue('ORDER_AMOUNT_MISMATCH', message, {
      ...details,
      currency: order.currency,
      expectedAmount: order.amount,
      actualAmount: payment.amount,
    });
  }
  return null;
}
