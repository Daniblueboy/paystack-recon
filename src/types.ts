import type { IssueCode, Severity } from './codes.ts';

/**
 * A Paystack or bank ID.
 *
 * Paystack IDs can be larger than JavaScript numbers can hold exactly. Pass large IDs as
 * strings. A number above `Number.MAX_SAFE_INTEGER` is rejected, because it may already
 * have been rounded to a different ID.
 */
export type Id = string | number;

/** An order your own records say was paid through Paystack. */
export interface Order {
  reference: string;
  /** Whole number in the currency subunit, such as kobo. */
  amount: number;
  currency: string;
  /** A date (`2026-12-14`) or a full timestamp with a time zone. */
  paidAt?: string;
}

/** A Paystack transaction. Field names match the Paystack API, and extra fields are ignored. */
export interface Transaction {
  id: Id;
  reference: string;
  status: string;
  /** Whole number in the currency subunit, such as kobo. */
  amount: number;
  fees?: number | null;
  currency: string;
  /** Required when the status is `success`. */
  paid_at?: string | null;
  subaccount?: unknown;
  split?: unknown;
  fees_split?: unknown;
}

/** A Paystack settlement. Field names match the Paystack API, except `transactionIds`. */
export interface Settlement {
  id: Id;
  status: string;
  currency: string;
  total_processed: number;
  total_fees: number;
  total_amount: number;
  effective_amount?: number | null;
  deductions?: unknown;
  settlement_date: string;
  /** The IDs of every transaction Paystack lists in this settlement. */
  transactionIds: readonly Id[];
}

/** Money that came into the bank account. Leave out money that went out. */
export interface BankCredit {
  id: Id;
  /** Whole number in the currency subunit, such as kobo. */
  amount: number;
  currency: string;
  date: string;
  narration?: string | null;
}

export interface ReconcileOptions {
  /**
   * Working days between a payment and its payout, by currency. Entries here replace
   * or extend the built-in timelines for NGN, GHS, KES, ZAR, XOF and USD.
   */
  settlementWorkingDays?: Readonly<Record<string, number>>;
  /** Working days after the settlement date in which the bank credit should appear. Default 3. */
  bankDateWindowDays?: number;
  /** Public holidays, as `YYYY-MM-DD`. Weekends are always skipped. */
  holidays?: readonly string[];
  /** Your time zone, used to turn timestamps into dates. Default 60, which is Nigeria. */
  utcOffsetMinutes?: number;
  /**
   * The first and last payment dates your order list covers, as `YYYY-MM-DD`. A payment outside
   * them that has no order is counted in the notes, not reported as an issue.
   */
  ordersFrom?: string;
  ordersTo?: string;
  /**
   * Text that appears on your bank statement for every Paystack credit, such as `PAYSTACK`.
   * Without it, a credit with the wrong amount cannot be recognised as Paystack's.
   */
  paystackNarration?: string;
}

export interface ReconcileInput {
  orders: readonly Order[];
  transactions: readonly Transaction[];
  settlements: readonly Settlement[];
  /** Leave out to stop at settlement. */
  bankCredits?: readonly BankCredit[];
  /** The date the check is made for, as `YYYY-MM-DD`. */
  asOf: string;
  options?: ReconcileOptions;
}

export interface Issue {
  code: IssueCode;
  severity: Severity;
  /** Plain English, ready to show to a shop owner. */
  message: string;
  orderRef?: string;
  transactionId?: string;
  settlementId?: string;
  bankCreditId?: string;
  /** Other IDs involved, such as the possible matches for an ambiguous credit. */
  relatedIds?: string[];
  currency?: string;
  /** Subunit amounts, when the issue is about two figures that differ. */
  expectedAmount?: number;
  actualAmount?: number;
}

/** An order traced as far as the check went, with nothing left to question. */
export interface CompleteOrder {
  orderRef: string;
  amount: number;
  currency: string;
  transactionId: string;
  settlementId: string;
  /** Missing when the bank step was not checked. */
  bankCreditId?: string;
}

/** An order that did not get all the way, and the step where it stopped. */
export interface StoppedOrder {
  orderRef: string;
  amount: number;
  currency: string;
  stoppedAt: 'payment' | 'settlement' | 'bank';
  /** The issue that stopped it. */
  reason: IssueCode;
  severity: Severity;
  transactionId?: string;
  settlementId?: string;
}

export interface CountAndTotal {
  count: number;
  /** Subunit total. */
  amount: number;
}

export interface CurrencySummary {
  currency: string;
  /** Always equals complete + waiting + needsAttention. */
  orders: CountAndTotal;
  complete: CountAndTotal;
  /** Stopped only because the money is not due yet. */
  waiting: CountAndTotal;
  needsAttention: CountAndTotal;
  /** Successful Paystack payments, before fees. */
  payments: CountAndTotal;
  /** Settlements Paystack marked as successful, after fees. */
  settlementsPaid: CountAndTotal;
  /** Bank credits matched to a settlement. */
  bankCreditsMatched: CountAndTotal;
}

export interface Summary {
  issues: Record<Severity, number>;
  /** One entry per currency, in alphabetical order. Currencies are never added together. */
  currencies: CurrencySummary[];
}

export interface Report {
  asOf: string;
  /** False when no bank credits were supplied, so nothing is known about the bank step. */
  bankChecked: boolean;
  summary: Summary;
  complete: CompleteOrder[];
  stopped: StoppedOrder[];
  issues: Issue[];
  /** Things the reader should know about how the check was run. */
  notes: string[];
}
