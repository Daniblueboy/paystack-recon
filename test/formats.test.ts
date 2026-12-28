import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { dateReader, parseMoney } from '../src/formats.ts';
import { parseJson } from '../src/json.ts';

describe('reading amounts', () => {
  test('turns naira into kobo exactly', () => {
    const amounts: Record<string, number> = {
      '1,250.50': 125_050,
      '1250.5': 125_050,
      '1250': 125_000,
      '0.07': 7,
      '0': 0,
      '007.10': 710,
      '1,234,567.89': 123_456_789,
      '₦1,250.50': 125_050,
      '₦ 1,250.50': 125_050,
      'NGN 1,250.50': 125_050,
      '1,250.50 NGN': 125_050,
      '1250.5000': 125_050,
      // These two come out wrong when multiplied by 100 as decimals.
      '1.15': 115,
      '8.41': 841,
      '90,071,992,547,409.91': Number.MAX_SAFE_INTEGER,
      '-1,250.50': -125_050,
      '(1,250.50)': -125_050,
    };
    for (const [text, kobo] of Object.entries(amounts)) {
      assert.equal(parseMoney(text, 'NGN'), kobo, text);
    }
  });

  test('refuses anything it would have to guess at', () => {
    const unclear = [
      '',
      ' ',
      'abc',
      '1.250,50',
      '1,25',
      '12,50.00',
      ',500',
      '1,2500',
      '1250.505',
      '1 250.50',
      '1.2.3',
      '$5.00',
      'USD 5.00',
      '1e5',
      '5-',
      '--5',
      '(5',
      '90,071,992,547,409.92',
      '.',
      '.50',
    ];
    for (const text of unclear) assert.equal(parseMoney(text, 'NGN'), undefined, text);
  });
});

describe('reading dates', () => {
  const read = (format: string, text: string) => dateReader(format)?.(text);

  test('uses the format it is told, so the same text can mean two dates', () => {
    assert.equal(read('DD/MM/YYYY', '03/12/2026'), '2026-12-03');
    assert.equal(read('MM/DD/YYYY', '03/12/2026'), '2026-03-12');
  });

  test('reads the formats banks use', () => {
    assert.equal(read('DD-MMM-YYYY', '14-Dec-2026'), '2026-12-14');
    assert.equal(read('DD-MMM-YY', '14-DEC-26'), '2026-12-14');
    assert.equal(read('DD MMM YYYY', '4 September 2026'), '2026-09-04');
    assert.equal(read('YYYY-MM-DD', '2026-12-14'), '2026-12-14');
    assert.equal(read('D/M/YYYY', '4/9/2026'), undefined);
    assert.equal(read('DD/MM/YYYY', '4/9/2026'), '2026-09-04');
  });

  test('ignores a time after the date', () => {
    assert.equal(read('DD/MM/YYYY', '14/12/2026 10:22'), '2026-12-14');
    assert.equal(read('DD/MM/YYYY', '14/12/2026 10:22:05 PM'), '2026-12-14');
    assert.equal(read('YYYY-MM-DD', '2026-12-14T10:22:05.000'), '2026-12-14');
  });

  test('refuses a date that does not fit, or does not exist', () => {
    assert.equal(read('MM/DD/YYYY', '14/12/2026'), undefined);
    assert.equal(read('DD/MM/YYYY', '30/02/2026'), undefined);
    assert.equal(read('DD/MM/YYYY', '14-12-2026'), undefined);
    assert.equal(read('DD/MM/YYYY', '14/12/26'), undefined);
    assert.equal(read('DD/MM/YYYY', '14/12/2026 or so'), undefined);
    assert.equal(read('DD-MMM-YYYY', '14-Foo-2026'), undefined);
    assert.equal(read('DD-MMM-YYYY', '14-Ma-2026'), undefined);
  });

  test('refuses a format without exactly one day, month and year', () => {
    for (const format of ['', 'DD/MM', 'DD/DD/YYYY', 'DD/MM/MMM/YYYY', 'date', 'dd/mm/yyyy']) {
      assert.equal(dateReader(format), undefined, format);
    }
  });

  test('treats other characters in a format as themselves', () => {
    assert.equal(read('DD.MM.YYYY', '14.12.2026'), '2026-12-14');
    assert.equal(read('DD.MM.YYYY', '14/12/2026'), undefined);
  });
});

describe('reading JSON', () => {
  test('keeps IDs that are too large for a JavaScript number', () => {
    assert.deepEqual(
      parseJson('{"id":18446744073709551615,"next":[9007199254740993],"amount":5}'),
      {
        id: '18446744073709551615',
        next: ['9007199254740993'],
        amount: 5,
      },
    );
  });

  test('leaves ordinary values alone', () => {
    const text = '{"a":1,"b":-2.5,"c":"9007199254740993","d":null,"e":true,"f":[],"g":1e3}';
    assert.deepEqual(parseJson(text), JSON.parse(text));
  });
});
