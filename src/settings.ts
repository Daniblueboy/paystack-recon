import type { FileSettings } from './files.ts';
import { BANK_COLUMNS, ORDER_COLUMNS } from './files.ts';
import { dateReader } from './formats.ts';
import type { Row } from './input.ts';
import { isRow } from './input.ts';
import { Problems } from './problems.ts';
import type { ReconcileOptions } from './types.ts';

export interface Settings {
  orders: FileSettings;
  bank: FileSettings;
  options: ReconcileOptions;
}

const FILE_SETTINGS = ['columns', 'dateFormat', 'currency', 'amountUnit'];

/** Checks a settings file. Unknown names are refused, so a spelling mistake is never ignored. */
export function checkSettings(value: unknown, file: string): Settings {
  const problems = new Problems();
  const add = (name: string, problem: string) =>
    problems.add(name === '' ? file : `${file}: ${name}`, problem);

  function readGroup(parent: Row, name: string, path = name): Row {
    const group = parent[name] ?? {};
    if (isRow(group)) return group;
    add(path, 'must be a group of settings in { }');
    return {};
  }

  function refuseUnknown(group: Row, known: readonly string[], path: string): void {
    for (const name of Object.keys(group)) {
      if (known.includes(name)) continue;
      add(path, `has a setting that does not exist: "${name}". It can have: ${known.join(', ')}`);
    }
  }

  function checkFileSettings(name: 'orders' | 'bank', fields: readonly string[]): FileSettings {
    const group = readGroup(root, name);
    refuseUnknown(group, FILE_SETTINGS, name);

    const columns = readGroup(group, 'columns', `${name}.columns`);
    refuseUnknown(columns, fields, `${name}.columns`);
    for (const [field, column] of Object.entries(columns)) {
      if (typeof column !== 'string' || column.trim() === '') {
        add(`${name}.columns.${field}`, 'must be the name of a column');
      }
    }

    const { dateFormat, currency, amountUnit } = group;
    if (dateFormat !== undefined && (typeof dateFormat !== 'string' || !dateReader(dateFormat))) {
      add(
        `${name}.dateFormat`,
        'must have one day, month and year, such as DD/MM/YYYY, MM/DD/YYYY or DD-MMM-YY',
      );
    }
    if (currency !== undefined && (typeof currency !== 'string' || !/^[a-z]{3}$/i.test(currency))) {
      add(`${name}.currency`, 'must be a three-letter code such as NGN');
    }
    if (amountUnit !== undefined && amountUnit !== 'main' && amountUnit !== 'subunit') {
      add(`${name}.amountUnit`, 'must be "main" for naira, or "subunit" for kobo');
    }
    return group as FileSettings;
  }

  if (!isRow(value)) add('', 'must hold one group of settings in { }');
  const root = isRow(value) ? value : {};
  refuseUnknown(root, ['orders', 'bank', 'options'], '');
  const settings = {
    orders: checkFileSettings('orders', Object.keys(ORDER_COLUMNS)),
    bank: checkFileSettings('bank', Object.keys(BANK_COLUMNS)),
    // The core checks the options themselves.
    options: readGroup(root, 'options') as ReconcileOptions,
  };
  problems.throwIfAny();
  return settings;
}
