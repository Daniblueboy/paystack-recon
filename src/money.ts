import { InputError } from './errors.ts';

/** Adds two subunit amounts, and refuses if the answer can no longer be held exactly. */
export function add(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    throw new InputError(['The amounts are too large to add up exactly. Check a shorter period.']);
  }
  return sum;
}

/**
 * Writes a subunit amount as "NGN 1,250.50", using text only so no rounding can happen.
 * Paystack uses 100 subunits for every currency it supports, including XOF.
 */
export function formatMoney(amount: number, currency: string): string {
  return `${currency} ${formatPlainAmount(amount).replace(/\B(?=(\d{3})+\.)/g, ',')}`;
}

/** Writes a subunit amount as "1250.50", for spreadsheets. */
export function formatPlainAmount(amount: number): string {
  const digits = String(Math.abs(amount)).padStart(3, '0');
  return `${amount < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
