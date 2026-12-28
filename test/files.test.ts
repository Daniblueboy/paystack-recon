import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { FileSettings } from '../src/files.ts';
import { readBankCredits, readOrders } from '../src/files.ts';
import { InputError } from '../src/index.ts';

const orders = (text: string, settings: FileSettings = {}) =>
  readOrders(text, 'orders.csv', settings);
const bank = (text: string, settings: FileSettings = {}) =>
  readBankCredits(text, 'bank.csv', { currency: 'NGN', dateFormat: 'DD/MM/YYYY', ...settings });

function problems(read: () => unknown): readonly string[] {
  try {
    read();
  } catch (error) {
    assert.ok(error instanceof InputError, String(error));
    return error.problems;
  }
  return assert.fail('should have been refused');
}

describe('reading orders', () => {
  test('reads the standard columns in any order, and ignores the rest', () => {
    const text =
      'Customer,amount,reference,currency,paid_at\nAda,"1,250.50",ORD-1,ngn,2026-12-14\n';
    assert.deepEqual(orders(text), [
      { reference: 'ORD-1', amount: 125_050, currency: 'NGN', paidAt: '2026-12-14' },
    ]);
  });

  test('does without a paid date', () => {
    assert.deepEqual(orders('reference,amount,currency\nORD-1,1,NGN'), [
      { reference: 'ORD-1', amount: 100, currency: 'NGN' },
    ]);
    assert.deepEqual(orders('reference,amount,currency,paid_at\nORD-1,1,NGN,'), [
      { reference: 'ORD-1', amount: 100, currency: 'NGN' },
    ]);
  });

  test('uses the column names, date format and currency in the settings', () => {
    const text = 'Order No,Total (₦),Paid On\nORD-1,"₦1,250.50",03/12/2026\n';
    const columns = { reference: 'Order No', amount: 'Total (₦)', paidAt: 'Paid On' };
    assert.deepEqual(orders(text, { columns, dateFormat: 'DD/MM/YYYY', currency: 'NGN' }), [
      { reference: 'ORD-1', amount: 125_050, currency: 'NGN', paidAt: '2026-12-03' },
    ]);
  });

  test('matches column names without minding capitals or extra spaces', () => {
    assert.equal(orders(' Reference ,AMOUNT,Currency\nORD-1,1,NGN').length, 1);
  });

  test('takes amounts already in kobo when told to', () => {
    const settings: FileSettings = { amountUnit: 'subunit' };
    assert.equal(
      orders('reference,amount,currency\nORD-1,125050,NGN', settings)[0]!.amount,
      125_050,
    );
    assert.equal(
      problems(() => orders('reference,amount,currency\nORD-1,1250.50,NGN', settings)).length,
      1,
    );
  });

  test('keeps references exactly, including leading zeros', () => {
    assert.equal(orders('reference,amount,currency\n000123,1,NGN')[0]!.reference, '000123');
  });

  test('lists every bad row with its line in the file', () => {
    const text =
      'reference,amount,currency,paid_at\n,1,NGN,\n\nORD-2,12.505,NGN,\nORD-3,1,naira,\nORD-4,1,NGN,14/12/2026\nORD-5,-1,NGN,\n';
    const found = problems(() => orders(text));
    assert.equal(found.length, 5);
    assert.match(found[0]!, /^orders\.csv line 2 has no reference.*not paid through Paystack/);
    assert.match(found[1]!, /^orders\.csv line 4 .*"12\.505"/);
    assert.match(found[2]!, /^orders\.csv line 5 .*"naira"/);
    assert.match(found[3]!, /^orders\.csv line 6 .*"14\/12\/2026".*YYYY-MM-DD.*dateFormat/);
    assert.match(found[4]!, /^orders\.csv line 7 .*"-1"/);
  });

  test('says which columns are missing, and which were found', () => {
    const [found] = problems(() => orders('Ref,Total,currency\nORD-1,1,NGN'));
    assert.match(found!, /^orders\.csv .*"reference".*"amount".*Ref, Total, currency/);
  });

  test('asks for the currency instead of assuming one', () => {
    const found = problems(() => orders('reference,amount\nORD-1,1\nORD-2,1'));
    assert.equal(found.length, 1);
    assert.match(found[0]!, /no column named "currency".*set its "currency"/);
  });

  test('believes the currency column over the settings, which only fill the gaps', () => {
    const text = 'reference,amount,currency\nORD-1,1,USD\nORD-2,1,';
    const currencies = orders(text, { currency: 'NGN' }).map((order) => order.currency);
    assert.deepEqual(currencies, ['USD', 'NGN']);
  });

  test('refuses a column that was named in the settings but is not in the file', () => {
    const settings: FileSettings = { columns: { paidAt: 'Paid On' } };
    const [found] = problems(() => orders('reference,amount,currency\nORD-1,1,NGN', settings));
    assert.match(found!, /"Paid On"/);
  });

  test('refuses two columns with the same name', () => {
    const [found] = problems(() => orders('reference,amount,currency,Amount\nORD-1,1,NGN,2'));
    assert.match(found!, /more than one.*"amount"/);
  });

  test('refuses a row that an unquoted comma has split', () => {
    const [found] = problems(() => orders('reference,amount,currency\nORD-1,1,250.50,NGN'));
    assert.match(found!, /line 2 has 4 cells.*3.*comma/);
    // Empty cells at the end are harmless, and common in spreadsheets.
    assert.equal(orders('reference,amount,currency\nORD-1,1,NGN,,').length, 1);
  });

  test('refuses a file with a header and no orders, which would look like a clean result', () => {
    assert.match(
      problems(() => orders('reference,amount,currency\n'))[0]!,
      /^orders\.csv has no orders/,
    );
  });

  test('refuses an empty file', () => {
    assert.match(problems(() => orders(''))[0]!, /^orders\.csv is empty/);
  });
});

describe('reading a bank statement', () => {
  test('finds the header below the account details', () => {
    const text = [
      'Example Bank,,,',
      'Account name,Palm & Thread,,',
      '',
      'Date,Narration,Debit,Credit',
      '15/12/2026,NIP PAYSTACK,,"4,825.00"',
    ].join('\n');
    const { credits } = bank(text, { columns: { amount: 'Credit' } });
    assert.deepEqual(credits, [
      {
        id: 'line 5',
        amount: 482_500,
        currency: 'NGN',
        date: '2026-12-15',
        narration: 'NIP PAYSTACK',
      },
    ]);
  });

  test('leaves out money that went out, and says how many rows', () => {
    const text =
      'date,amount\n15/12/2026,100\n15/12/2026,-50\n15/12/2026,\n15/12/2026,0.00\n15/12/2026,-\n15/12/2026,(20.00)';
    const { credits, notes } = bank(text);
    assert.deepEqual(
      credits.map((c) => c.amount),
      [10_000],
    );
    assert.deepEqual(notes, ['bank.csv: 5 rows with no money in were left out.']);
  });

  test('keeps two equal credits on one day apart', () => {
    const { credits } = bank('date,amount\n15/12/2026,100\n15/12/2026,100');
    assert.deepEqual(
      credits.map((c) => c.id),
      ['line 2', 'line 3'],
    );
  });

  test('never guesses between day first and month first', () => {
    const text = 'date,amount\n03/12/2026,100';
    const [found] = problems(() => readBankCredits(text, 'bank.csv', { currency: 'NGN' }));
    assert.match(found!, /"03\/12\/2026".*YYYY-MM-DD.*dateFormat/);
    assert.equal(bank(text).credits[0]!.date, '2026-12-03');
    assert.equal(bank(text, { dateFormat: 'MM/DD/YYYY' }).credits[0]!.date, '2026-03-12');
  });

  test('refuses a total row, because it has money but no date', () => {
    assert.match(
      problems(() => bank('date,amount\n15/12/2026,100\nTotal,100'))[0]!,
      /line 3.*"Total"/,
    );
    assert.match(problems(() => bank('date,amount\n,100'))[0]!, /line 2 has no date/);
  });

  test('refuses an amount it cannot read, such as one marked DR', () => {
    assert.match(
      problems(() => bank('date,amount\n15/12/2026,100.00 DR'))[0]!,
      /line 2.*"100\.00 DR"/,
    );
  });
});
