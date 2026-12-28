import type { IssueCode, Severity } from './codes.ts';
import { ISSUE_CODES } from './codes.ts';
import { compareIds } from './sort.ts';
import type { Issue } from './types.ts';

const CODE_ORDER = new Map(Object.keys(ISSUE_CODES).map((code, index) => [code, index]));
const SEVERITY_ORDER: Record<Severity, number> = { problem: 0, review: 1, info: 2 };

export function createIssue(
  code: IssueCode,
  message: string,
  details: Omit<Issue, 'code' | 'severity' | 'message'>,
): Issue {
  return { code, severity: ISSUE_CODES[code].severity, message, ...details };
}

/** Most serious first, then in the order the money moves, then by ID. */
export function compareIssues(a: Issue, b: Issue): number {
  return (
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
    CODE_ORDER.get(a.code)! - CODE_ORDER.get(b.code)! ||
    compareIds(a.orderRef, b.orderRef) ||
    compareIds(a.transactionId, b.transactionId) ||
    compareIds(a.settlementId, b.settlementId) ||
    compareIds(a.bankCreditId, b.bankCreditId)
  );
}

/** Writes "a, b and c", and shortens a long list so that a message stays readable. */
export function listInWords(items: readonly string[], limit = 3): string {
  const shown =
    items.length > limit ? [...items.slice(0, limit), `${items.length - limit} more`] : items;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}
