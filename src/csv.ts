import { InputError } from './errors.ts';

export interface CsvRow {
  /** The line in the file where the row starts, counting from 1. */
  line: number;
  cells: string[];
}

const BYTE_ORDER_MARK = '\uFEFF';

/** Reads comma-separated text. Blank rows are left out, and line numbers match the file. */
export function parseCsv(text: string): CsvRow[] {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const rows: CsvRow[] = [];
  let line = 1;
  let row: CsvRow = { line, cells: [] };
  let cell = '';
  let quoted: 'no' | 'open' | 'closed' = 'no';
  let quoteLine = 0;

  const endCell = () => {
    row.cells.push(quoted === 'no' ? cell.trim() : cell);
    cell = '';
    quoted = 'no';
  };
  const endRow = () => {
    endCell();
    if (row.cells.some((value) => value.trim() !== '')) rows.push(row);
    row = { line, cells: [] };
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted === 'open') {
      if (char === '\n') line++;
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = 'closed';
    } else if (char === ',') {
      endCell();
    } else if (char === '\n') {
      line++;
      endRow();
    } else if (quoted === 'closed') {
      if (char.trim() !== '') {
        throw new InputError([`Line ${line} has text straight after a closing quote mark.`]);
      }
    } else if (char === '"' && cell.trim() === '') {
      cell = '';
      quoted = 'open';
      quoteLine = line;
    } else {
      cell += char;
    }
  }
  if (quoted === 'open') {
    throw new InputError([`A quote mark opens on line ${quoteLine} and is never closed.`]);
  }
  endRow();
  return rows;
}

/**
 * Writes comma-separated text for a spreadsheet. A cell that a spreadsheet could run as a
 * formula gets a leading apostrophe, which makes it plain text.
 */
export function toCsv(rows: readonly (readonly string[])[]): string {
  const lines = rows.map((row) => `${row.map(writeCell).join(',')}\r\n`);
  return BYTE_ORDER_MARK + lines.join('');
}

function writeCell(value: string): string {
  const safe = /^\s*[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]|^\s|\s$/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
