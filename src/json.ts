/**
 * Reads JSON without damaging large IDs. `JSON.parse` alone turns 9007199254740993 into
 * 9007199254740992, which is a different transaction. Whole numbers too large to hold
 * exactly are returned as text instead.
 */
export function parseJson(text: string): unknown {
  // The third argument is in every supported Node version, but not in every type library.
  const keepLargeNumbers = (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number' || Number.isSafeInteger(value)) return value;
    const source = context?.source;
    if (source === undefined) throw new Error('This version of Node cannot read large IDs safely.');
    return /^-?\d+$/.test(source) ? source : value;
  };
  return JSON.parse(text, keepLargeNumbers);
}
