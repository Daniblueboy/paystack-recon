/**
 * How serious an issue is.
 *
 * - `problem`: something is wrong, or money is overdue.
 * - `review`: the data does not say enough to be sure, so a person should look.
 * - `info`: nothing is wrong yet. The money is simply not due.
 */
export type Severity = 'problem' | 'review' | 'info';

export interface IssueCodeInfo {
  readonly severity: Severity;
  readonly meaning: string;
  readonly nextStep: string;
}

/**
 * Every issue the library can report, in the order the money moves.
 *
 * These names are part of the public API. Renaming or removing one is a breaking change.
 */
export const ISSUE_CODES = {
  ORDER_PAYMENT_NOT_FOUND: {
    severity: 'problem',
    meaning: 'An order is marked as paid, but no Paystack payment has its reference.',
    nextStep:
      'Check the reference on the order, then search for it in Paystack before you deliver.',
  },
  ORDER_PAYMENT_NOT_SUCCESSFUL: {
    severity: 'problem',
    meaning: 'An order is marked as paid, but its Paystack payment did not succeed.',
    nextStep:
      'Do not treat the order as paid. Ask the customer to pay again if they still want it.',
  },
  ORDER_AMOUNT_MISMATCH: {
    severity: 'problem',
    meaning: 'The customer paid a different amount from the order total.',
    nextStep: 'Compare the order with the payment, then collect the balance or refund the extra.',
  },
  ORDER_CURRENCY_MISMATCH: {
    severity: 'problem',
    meaning: 'The order and its payment are in different currencies.',
    nextStep: 'Check which currency the customer was charged in, then correct the order.',
  },
  PAYMENT_WITHOUT_ORDER: {
    severity: 'problem',
    meaning: 'A customer paid, but no order has that reference.',
    nextStep:
      'Check that your order list covers that date. If it does, find out what the customer bought before you record the order or refund them.',
  },
  DUPLICATE_ORDER_REFERENCE: {
    severity: 'problem',
    meaning: 'Two or more orders share one payment reference.',
    nextStep: 'Find which order the payment belongs to, then correct the others.',
  },
  DUPLICATE_PAYMENT_REFERENCE: {
    severity: 'problem',
    meaning: 'Two or more successful payments share one reference.',
    nextStep: 'Check whether the customer was charged twice. Refund the extra payment if so.',
  },
  PAYMENT_REVERSED: {
    severity: 'review',
    meaning: 'The payment was refunded or charged back.',
    nextStep: 'Confirm that you expected this, then update the order.',
  },
  PAYMENT_STATUS_UNKNOWN: {
    severity: 'review',
    meaning: 'The payment has a status this tool does not recognise.',
    nextStep: 'Open the payment in Paystack to see what happened to it.',
  },
  PAYMENT_NOT_YET_SETTLED: {
    severity: 'info',
    meaning: 'The payment succeeded and its payout is not due yet.',
    nextStep: 'Nothing to do now. Check again after the due date.',
  },
  PAYMENT_SETTLEMENT_LATE: {
    severity: 'problem',
    meaning: 'The payment succeeded, but it is in no payout and the due date has passed.',
    nextStep: 'Make sure your settlements file is up to date, then contact Paystack support.',
  },
  PAYMENT_IN_MULTIPLE_SETTLEMENTS: {
    severity: 'review',
    meaning: 'One payment is listed in more than one payout.',
    nextStep: 'Check whether the payment was split with a subaccount.',
  },
  SETTLEMENT_PENDING: {
    severity: 'info',
    meaning: 'Paystack has not paid this settlement out yet, and it is not overdue.',
    nextStep: 'Nothing to do now. Check again after the settlement date.',
  },
  SETTLEMENT_LATE: {
    severity: 'problem',
    meaning: 'The settlement is still pending after its date.',
    nextStep: 'Look for an email from Paystack about a hold, then contact their support.',
  },
  SETTLEMENT_FAILED: {
    severity: 'problem',
    meaning: 'Paystack marked this settlement as failed.',
    nextStep: 'Check your payout account details in Paystack, then contact their support.',
  },
  SETTLEMENT_TOTAL_MISMATCH: {
    severity: 'problem',
    meaning: 'The payments in a settlement do not add up to its totals, with no known reason.',
    nextStep:
      'Download the settlement again. If it still does not add up, contact Paystack support.',
  },
  SETTLEMENT_PAYMENT_NOT_SUPPLIED: {
    severity: 'review',
    meaning: 'A settlement lists a payment that is missing from the payments you supplied.',
    nextStep: 'Export payments for a longer period, then run the check again.',
  },
  SETTLEMENT_NEEDS_REVIEW: {
    severity: 'review',
    meaning: 'The settlement has deductions, splits or details this tool cannot confirm.',
    nextStep: 'Open the settlement in Paystack and read its activity section.',
  },
  BANK_CREDIT_NOT_YET_DUE: {
    severity: 'info',
    meaning: 'Paystack has paid the settlement, and your bank still has time to show it.',
    nextStep: 'Nothing to do now. Check again after the date shown.',
  },
  BANK_CREDIT_NOT_FOUND: {
    severity: 'problem',
    meaning: 'No single bank credit matches a settlement that Paystack says it paid.',
    nextStep: 'Check that the bank file covers those dates, and whether the money came in parts.',
  },
  BANK_CREDIT_AMOUNT_MISMATCH: {
    severity: 'problem',
    meaning: 'A Paystack credit arrived, but its amount differs from the settlement.',
    nextStep: 'Ask your bank about charges, then compare the settlement in Paystack.',
  },
  AMBIGUOUS_BANK_CREDIT: {
    severity: 'review',
    meaning: 'More than one match is possible between settlements and bank credits.',
    nextStep: 'Match these by hand. The tool does not pick one for you.',
  },
} as const satisfies Record<string, IssueCodeInfo>;

export type IssueCode = keyof typeof ISSUE_CODES;
