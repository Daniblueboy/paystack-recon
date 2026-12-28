/** A calendar date, counted in days from 1 January 1970. */
export type Day = number;

export const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Reads `YYYY-MM-DD`. Returns undefined for anything else, including impossible dates. */
export function parseDate(text: unknown): Day | undefined {
  const match = typeof text === 'string' ? DATE.exec(text) : null;
  if (!match) return undefined;
  const [, year, month, day] = match;
  const time = Date.UTC(Number(year), Number(month) - 1, Number(day));
  // Date.UTC turns 30 February into 2 March, so check that the date survived.
  return new Date(time).toISOString().startsWith(match[0]) ? time / DAY_MS : undefined;
}

/** Reads a date, or a timestamp with a time zone. Returns the reason when it cannot. */
export function parseDateOrTime(text: unknown, utcOffsetMinutes: number): Day | string {
  const day = parseDate(text);
  if (day !== undefined) return day;

  const match = typeof text === 'string' ? TIMESTAMP.exec(text) : null;
  if (match && parseDate(match[1]) !== undefined) {
    if (!match[2]) return 'has a time but no time zone. Add one, such as "Z" or "+01:00"';
    const time = Date.parse(match[0]);
    if (!Number.isNaN(time)) return Math.floor((time + utcOffsetMinutes * 60_000) / DAY_MS);
  }
  return 'must be a date like 2026-12-31, or a timestamp like 2026-12-31T09:30:00Z';
}

/** Writes a day as "15 December 2026". */
export function formatDay(day: Day): string {
  const date = new Date(day * DAY_MS);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** Counts forward in working days, skipping weekends and the public holidays supplied. */
export class WorkingCalendar {
  readonly #holidays: ReadonlySet<Day>;

  constructor(holidays: ReadonlySet<Day>) {
    this.#holidays = holidays;
  }

  #isWorkingDay(day: Day): boolean {
    const weekday = new Date(day * DAY_MS).getUTCDay();
    return weekday !== 0 && weekday !== 6 && !this.#holidays.has(day);
  }

  /** The given number of working days after `day`. Zero gives `day`, or the next working day. */
  add(day: Day, workingDays: number): Day {
    let result = day;
    for (let left = workingDays; left > 0; left--) {
      result = this.#nextWorkingDay(result + 1);
    }
    return this.#nextWorkingDay(result);
  }

  #nextWorkingDay(day: Day): Day {
    let result = day;
    while (!this.#isWorkingDay(result)) result++;
    return result;
  }
}
