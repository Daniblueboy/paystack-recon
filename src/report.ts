import type { Severity } from './codes.ts';
import { ISSUE_CODES } from './codes.ts';
import { toCsv } from './csv.ts';
import { formatMoney, formatPlainAmount } from './money.ts';
import type { Issue, Report, StoppedOrder } from './types.ts';

const RESULTS: Record<Severity, string> = { problem: 'problem', review: 'review', info: 'waiting' };

const COLUMNS = [
  'order',
  'result',
  'amount',
  'currency',
  'stopped_at',
  'code',
  'message',
  'next_step',
  'payment_id',
  'settlement_id',
  'bank_credit',
] as const;

type ReportRow = Partial<Record<(typeof COLUMNS)[number], string | undefined>>;

/** One row for each order, then one for every issue that no order row has already explained. */
export function reportToCsv(report: Report): string {
  const findReason = indexIssues(report.issues);
  const explained = new Set<Issue>();

  const complete = report.complete.map(
    (order): ReportRow => ({
      order: order.orderRef,
      result: report.bankChecked ? 'reached the bank' : 'reached settlement',
      amount: formatPlainAmount(order.amount),
      currency: order.currency,
      payment_id: order.transactionId,
      settlement_id: order.settlementId,
      bank_credit: order.bankCreditId,
    }),
  );

  const stopped = report.stopped.map((order): ReportRow => {
    const issue = findReason(order);
    if (issue) explained.add(issue);
    return {
      order: order.orderRef,
      result: RESULTS[order.severity],
      amount: formatPlainAmount(order.amount),
      currency: order.currency,
      stopped_at: order.stoppedAt,
      code: order.reason,
      message: issue?.message,
      next_step: ISSUE_CODES[order.reason].nextStep,
      payment_id: order.transactionId,
      settlement_id: order.settlementId,
      bank_credit: issue?.bankCreditId,
    };
  });

  const others = report.issues
    .filter((issue) => !explained.has(issue))
    .map(
      (issue): ReportRow => ({
        order: issue.orderRef,
        result: RESULTS[issue.severity],
        code: issue.code,
        message: issue.message,
        next_step: ISSUE_CODES[issue.code].nextStep,
        payment_id: issue.transactionId,
        settlement_id: issue.settlementId,
        bank_credit: issue.bankCreditId,
      }),
    );

  const rows = [...complete, ...stopped, ...others];
  return toCsv([COLUMNS, ...rows.map((row) => COLUMNS.map((column) => row[column] ?? ''))]);
}

/** Finds the issue that stopped an order, by its payment, then its reference, then its settlement. */
function indexIssues(issues: readonly Issue[]): (order: StoppedOrder) => Issue | undefined {
  const index = new Map<string, Issue>();
  const keys = (code: string, found: Partial<Issue>) =>
    (['transactionId', 'orderRef', 'settlementId'] as const)
      .filter((name) => found[name] !== undefined)
      .map((name) => JSON.stringify([code, name, found[name]]));

  for (const issue of issues) {
    for (const key of keys(issue.code, issue)) if (!index.has(key)) index.set(key, issue);
  }
  return (order) => {
    const { transactionId, orderRef, settlementId } = order;
    const found = {
      orderRef,
      ...(transactionId !== undefined && { transactionId }),
      ...(settlementId !== undefined && { settlementId }),
    };
    return keys(order.reason, found)
      .map((key) => index.get(key))
      .find((issue) => issue);
  };
}

const HEADINGS = { problem: 'PROBLEMS', review: 'PLEASE REVIEW' };
const MOST_ISSUES_SHOWN = 20;

/** A summary to read on screen. Money that is only waiting is counted, not listed. */
export function reportToText(report: Report): string {
  const lines = [`Checked for ${report.asOf}`];

  for (const totals of report.summary.currencies) {
    const rows = [
      ['Orders marked as paid', totals.orders],
      [report.bankChecked ? 'Reached the bank' : 'Reached settlement', totals.complete],
      ['Not due yet', totals.waiting],
      ['Need attention', totals.needsAttention],
    ] as const;
    const amounts = rows.map(([, { amount }]) => formatMoney(amount, totals.currency));
    const width = Math.max(...amounts.map((amount) => amount.length));
    lines.push('');
    rows.forEach(([label, { count }], i) => {
      lines.push(
        `  ${label.padEnd(22)}${String(count).padStart(6)}   ${amounts[i]!.padStart(width)}`,
      );
    });
  }

  for (const severity of ['problem', 'review'] as const) {
    const issues = report.issues.filter((issue) => issue.severity === severity);
    if (issues.length === 0) continue;
    lines.push('', `${HEADINGS[severity]} (${issues.length})`);
    for (const { code, message } of issues.slice(0, MOST_ISSUES_SHOWN)) {
      lines.push(`  ${code}`, `    ${message}`, `    Next: ${ISSUE_CODES[code].nextStep}`);
    }
    const hidden = issues.length - MOST_ISSUES_SHOWN;
    if (hidden > 0) lines.push(`  ...and ${hidden} more. Add --out report.csv to see them all.`);
  }
  if (report.summary.issues.problem + report.summary.issues.review === 0) {
    lines.push('', 'No problems found.');
  }

  if (report.notes.length > 0) lines.push('', 'NOTES', ...report.notes.map((note) => `  ${note}`));
  return `${lines.join('\n')}\n`;
}
