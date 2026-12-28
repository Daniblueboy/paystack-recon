import { parseDate } from './dates.ts';

const PLAIN_AMOUNT = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/;

/**
 * Turns text such as "1,250.50" into a whole number of subunits, by moving digits and never
 * by multiplying decimals. Returns undefined when the text is unclear, such as "1.250,50".
 */
export function parseMoney(text: string, currency: string): number | undefined {
  let rest = text.trim();
  const inBrackets = /^\((.*)\)$/.exec(rest);
  const isNegative = inBrackets !== null || rest.startsWith('-');
  rest = inBrackets ? inBrackets[1]! : rest.replace(/^-/, '');

  for (const mark of ['₦', currency]) {
    if (rest.startsWith(mark)) rest = rest.slice(mark.length).trim();
    else if (rest.endsWith(mark)) rest = rest.slice(0, -mark.length).trim();
  }

  const match = PLAIN_AMOUNT.exec(rest);
  if (!match) return undefined;
  const [, whole, decimals = ''] = match;
  // Extra decimals are only safe to drop when they are zeros.
  if (!/^\d{0,2}0*$/.test(decimals)) return undefined;

  const amount = Number(whole!.replaceAll(',', '') + decimals.slice(0, 2).padEnd(2, '0'));
  if (!Number.isSafeInteger(amount)) return undefined;
  return isNegative && amount !== 0 ? -amount : amount;
}

/** Returns the date as `YYYY-MM-DD`, or undefined when the text does not fit the format. */
export type DateReader = (text: string) => string | undefined;

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

const DATE_PARTS: Record<string, { part: 'year' | 'month' | 'day'; pattern: string }> = {
  YYYY: { part: 'year', pattern: '(?<year>\\d{4})' },
  YY: { part: 'year', pattern: '(?<year>\\d{2})' },
  MMM: { part: 'month', pattern: '(?<month>[a-z]{3,9})' },
  MM: { part: 'month', pattern: '(?<month>\\d{1,2})' },
  DD: { part: 'day', pattern: '(?<day>\\d{1,2})' },
};

const OPTIONAL_TIME = '(?:[ T]+\\d{1,2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?: ?[ap]m)?)?';

/**
 * Makes a reader for one date format, such as `DD/MM/YYYY` or `DD-MMM-YY`. Returns undefined
 * when the format does not name exactly one day, month and year.
 */
export function dateReader(format: string): DateReader | undefined {
  const parts: string[] = [];
  const pattern = format.split(/(YYYY|YY|MMM|MM|DD)/).map((piece) => {
    const known = DATE_PARTS[piece];
    if (!known) return piece.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    parts.push(known.part);
    return known.pattern;
  });
  if (parts.sort().join() !== 'day,month,year') return undefined;
  const whole = new RegExp(`^${pattern.join('')}${OPTIONAL_TIME}$`, 'i');

  return (text) => {
    const found = whole.exec(text.trim())?.groups;
    if (!found) return undefined;
    const { year, month, day } = found as Record<'year' | 'month' | 'day', string>;
    const monthNumber = /^\d/.test(month)
      ? month
      : String(MONTHS.findIndex((name) => name.startsWith(month.toLowerCase())) + 1);
    const date = [
      year.length === 2 ? `20${year}` : year,
      monthNumber.padStart(2, '0'),
      day.padStart(2, '0'),
    ].join('-');
    return parseDate(date) === undefined ? undefined : date;
  };
}
