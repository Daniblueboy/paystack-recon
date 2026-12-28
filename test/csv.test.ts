import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { parseCsv, toCsv } from '../src/csv.ts';
import { InputError } from '../src/index.ts';

const cells = (text: string) => parseCsv(text).map((row) => row.cells);

describe('reading CSV', () => {
  test('keeps commas, quotes and line breaks that are inside quotes', () => {
    assert.deepEqual(cells('a,b\n"1,250.50","say ""hi"""\n"two\nlines",x\n'), [
      ['a', 'b'],
      ['1,250.50', 'say "hi"'],
      ['two\nlines', 'x'],
    ]);
  });

  test('ignores a byte order mark, blank lines and Windows line endings', () => {
    assert.deepEqual(cells('\uFEFFa,b\r\n\r\n1,2\r\n,\r\n   \r\n3,4'), [
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  test('gives the line in the file where each row starts', () => {
    const rows = parseCsv('a\n\n"x\ny"\nz\n');
    assert.deepEqual(
      rows.map((row) => row.line),
      [1, 3, 5],
    );
  });

  test('trims spaces around cells, but not inside quotes', () => {
    assert.deepEqual(cells('a , b,"  c "'), [['a', 'b', '  c ']]);
  });

  test('keeps empty cells in their place', () => {
    assert.deepEqual(cells('a,,c\n,b,\n'), [
      ['a', '', 'c'],
      ['', 'b', ''],
    ]);
  });

  test('refuses a quote that is never closed, and says where it opened', () => {
    assert.throws(
      () => parseCsv('a,b\n1,"2\n3,4\n'),
      (error: unknown) => {
        assert.ok(error instanceof InputError);
        assert.match(error.message, /line 2/);
        return true;
      },
    );
  });

  test('refuses text straight after a closing quote', () => {
    assert.throws(() => parseCsv('"a"b,c\n'), /Line 1 has text/);
  });
});

describe('writing CSV', () => {
  test('quotes only what needs it, and reads back the same', () => {
    const rows = [
      ['ref', 'note'],
      ['A-1', 'has, comma'],
      ['A-2', 'has "quotes"\nand a line break'],
      ['A-3', ''],
    ];
    const text = toCsv(rows);
    assert.match(text, /^\uFEFFref,note\r\nA-1,"has, comma"\r\n/);
    assert.deepEqual(cells(text), rows);
  });

  test('stops a spreadsheet from running a cell as a formula', () => {
    const risky = ['=1+1', '+234800', '-5', '@SUM(A1)', '\t=1', '\r=1'];
    for (const cell of risky) {
      const [[written] = []] = cells(toCsv([[cell, 'x']]));
      assert.equal(written, `'${cell}`, JSON.stringify(cell));
    }
    // A sign in the middle of a cell is harmless.
    assert.equal(toCsv([['A-1=2']]), '\uFEFFA-1=2\r\n');
  });

  test('stops a formula hidden behind leading spaces', () => {
    assert.deepEqual(cells(toCsv([['  =1+1', 'x']])), [["'  =1+1", 'x']]);
  });
});
