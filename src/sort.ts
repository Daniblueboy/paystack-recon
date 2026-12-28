const WHOLE_NUMBER = /^\d+$/;

/**
 * Orders IDs and references the same way on every machine: numbers first, by size, then
 * text. IDs are compared as text because they can be too large for a JavaScript number.
 */
export function compareIds(a: string = '', b: string = ''): number {
  const aIsNumber = WHOLE_NUMBER.test(a);
  if (aIsNumber !== WHOLE_NUMBER.test(b)) return aIsNumber ? -1 : 1;
  if (aIsNumber && a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}
