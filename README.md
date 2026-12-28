# paystack-recon

**Did every order I sold actually reach my bank account? If not, where did it stop?**

For businesses that take payments through Paystack. It follows each order from the payment, to
Paystack's payout, to the credit in your bank account, and tells you where any of them stopped.

Palm & Thread, a fabric shop that does not exist, had 11 orders marked as paid. This is what the
check said:

```text
Checked for 2026-12-23

  Orders marked as paid     11   NGN 247,000.00
  Reached the bank           3    NGN 75,000.00
  Not due yet                2    NGN 39,000.00
  Need attention             6   NGN 133,000.00

PROBLEMS (5)
...
  ORDER_AMOUNT_MISMATCH
    Order PT-1004 is for NGN 15,000.00, but the customer paid NGN 12,000.00. That is NGN 3,000.00 less.
    Next: Compare the order with the payment, then collect the balance or refund the extra.
...
  BANK_CREDIT_NOT_FOUND
    Settlement 88003 (NGN 59,000.00) was paid by Paystack, but no single bank credit for that amount was found from 17 December 2026 to 22 December 2026. Only credits with "PAYSTACK" in the description were searched.
    Next: Check that the bank file covers those dates, and whether the money came in parts.
...
```

It runs on your own computer. Your orders and bank statement are not sent anywhere.

> This is a checking aid, not accounting advice. Review the flagged items.
>
> Unofficial. Not affiliated with or endorsed by Paystack.
>
> Version 0.1.0 has not been tested on a real settlement or bank statement. Payments from
> a Paystack test account have been fetched and checked. Everything else was tested with invented
> data. Compare its first report with your own records before you rely on it.

## Check your own orders

You need Node.js 22 or newer.

```sh
npm install paystack-recon
```

### 1. Get your payments and settlements from Paystack

Paystack calls each payout to your bank a settlement. The fetch helper reads every page of both
lists. You give it a function that sends the request, so it never sees your secret key.

Save this as `fetch-paystack.mjs`:

```js
import { writeFileSync } from 'node:fs';
import { fetchPaystackData } from 'paystack-recon/fetch';

const data = await fetchPaystackData({
  from: '2026-12-01', // The first day your orders cover.
  to: '2026-12-28', // The day you are checking on.
  request: (path) =>
    fetch(`https://api.paystack.co${path}`, {
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
      signal: AbortSignal.timeout(30_000),
    }),
});

writeFileSync('transactions.json', JSON.stringify(data.transactions));
writeFileSync('settlements.json', JSON.stringify(data.settlements));
```

Put your key in a file called `.env`, as `PAYSTACK_SECRET_KEY=your key`, and run the script:

```sh
node --env-file=.env fetch-paystack.mjs
```

A live secret key can move money. Keep `.env` and the saved files out of your repository, and
delete the key when you are done.

The helper tries again when Paystack is busy. If any page fails for good, it throws an error and
returns nothing, because part of the data would give a wrong report. It drops customer and card
details, and reads your main account's settlements only, not those of subaccounts.

### 2. Export your orders and bank statement as CSV

| File | Columns | Notes |
| --- | --- | --- |
| Orders | `reference`, `amount`, `currency`, `paid_at` | Only orders your records say were paid through Paystack. `reference` is the Paystack reference. `paid_at` can be left out. |
| Bank statement | `date`, `amount`, `currency`, `narration` | `amount` is money that came in. Rows where it is blank, zero or negative are left out. `narration` is the bank's description, and can be left out. |

Amounts are in naira, such as `1,250.50`. Save the files as "CSV UTF-8" if you use Excel. Account
details above the bank statement's header are skipped, but remove any total row below it.

### 3. Describe your files

If your columns have other names, or your dates are not written as `2026-12-31`, say so in a
settings file. The tool never guesses whether `03/12/2026` is in March or December.

```json
{
  "orders": {
    "columns": { "reference": "Order No", "amount": "Total", "paidAt": "Paid On" },
    "dateFormat": "DD/MM/YYYY",
    "currency": "NGN"
  },
  "bank": {
    "columns": { "date": "Value Date", "amount": "Credit", "narration": "Description" },
    "dateFormat": "DD/MM/YYYY",
    "currency": "NGN"
  },
  "options": {
    "ordersFrom": "2026-12-01",
    "ordersTo": "2026-12-28",
    "paystackNarration": "PAYSTACK",
    "holidays": ["2026-12-25", "2026-12-28"]
  }
}
```

- **`columns`** needs only the names that differ from the ones above.
- **`dateFormat`** is made of `YYYY` or `YY`, `MM` or `MMM` (such as Dec), and `DD`.
- **`currency`** is for a file with no currency column.
- **`amountUnit`** can be set to `"subunit"` if your amounts are already in kobo.

### 4. Run the check

```sh
npx paystack-recon --orders orders.csv --transactions transactions.json --settlements settlements.json --bank bank.csv --config settings.json --as-of 2026-12-28 --out report.csv
```

`report.csv` has one row for each order, then a row for anything else that was found. Leave out
`--bank` to stop at the settlement. The report then says that the bank was not checked.

| Exit code | Meaning |
| --- | --- |
| 0 | No problems. Money that is not due yet still gives 0. |
| 2 | Something needs attention. |
| 1 | The check could not run. The message says what to fix, with line numbers. |

## Options

These go under `options` in the settings file, or in `options` when you use the library in code.

| Option | Default | What it does |
| --- | --- | --- |
| `ordersFrom` | none | The first payment date your order list covers. The first payout of a period often includes earlier payments. With this set, they are counted in a note and not reported as having no order. |
| `ordersTo` | none | The last payment date your order list covers. |
| `paystackNarration` | none | Text your bank shows on every Paystack credit. Set it if you can. Without it, any other credit for the same amount could be taken for the payout. |
| `holidays` | none | Public holidays. Without them, a payout delayed by a holiday is reported as late. |
| `bankDateWindowDays` | 3 | Working days for the bank credit to appear after the settlement date. |
| `settlementWorkingDays` | see below | Working days from payment to payout, by currency, such as `{ "NGN": 1 }`. |
| `utcOffsetMinutes` | 60 | Your time zone, in minutes from UTC. The default is Nigeria. |

The built-in payout times come from Paystack's
[help page](https://support.paystack.com/en/articles/2125314), read on 28 December 2026: 1 working
day for NGN and GHS, 2 for KES, ZAR and USD, and 3 for XOF.

## Use it in code

Amounts are whole numbers in the smallest unit, such as kobo. Field names match the Paystack API.

```js
import { reconcile } from 'paystack-recon';

const report = reconcile({
  orders: [{ reference: 'ORD-2', amount: 125_050, currency: 'NGN' }],
  transactions: [],
  settlements: [],
  asOf: '2026-12-28',
});

console.log(report.issues[0].message);
// Order ORD-2 (NGN 1,250.50) is marked as paid, but no Paystack payment has that reference.
```

`reconcile` reads no files, network or clock, so the same data always gives the same report. It
throws an `InputError` that lists every problem if the data cannot be trusted.

Paystack IDs can be too large for a JavaScript number. Pass large ones as text. The fetch helper
and the command line already do this.

The report has these parts:

- **`summary`**: counts and totals for each currency. Currencies are never added together.
- **`complete`**: orders that got all the way.
- **`stopped`**: orders that did not, with the step where each one stopped.
- **`issues`**: everything found, with a code, a message, and the IDs involved.
- **`bankChecked`** and **`notes`**: what was and was not checked.

## Issue codes

The codes will not change meaning, so you can build on them.

### Problems

| Code | What it means | What to do next |
| --- | --- | --- |
| `ORDER_PAYMENT_NOT_FOUND` | An order is marked as paid, but no Paystack payment has its reference. | Check the reference on the order, then search for it in Paystack before you deliver. |
| `ORDER_PAYMENT_NOT_SUCCESSFUL` | An order is marked as paid, but its Paystack payment did not succeed. | Do not treat the order as paid. Ask the customer to pay again if they still want it. |
| `ORDER_AMOUNT_MISMATCH` | The customer paid a different amount from the order total. | Compare the order with the payment, then collect the balance or refund the extra. |
| `ORDER_CURRENCY_MISMATCH` | The order and its payment are in different currencies. | Check which currency the customer was charged in, then correct the order. |
| `PAYMENT_WITHOUT_ORDER` | A customer paid, but no order has that reference. | Check that your order list covers that date. If it does, find out what the customer bought before you record the order or refund them. |
| `DUPLICATE_ORDER_REFERENCE` | Two or more orders share one payment reference. | Find which order the payment belongs to, then correct the others. |
| `DUPLICATE_PAYMENT_REFERENCE` | Two or more successful payments share one reference. | Check whether the customer was charged twice. Refund the extra payment if so. |
| `PAYMENT_SETTLEMENT_LATE` | The payment succeeded, but it is in no payout and the due date has passed. | Make sure your settlements file is up to date, then contact Paystack support. |
| `SETTLEMENT_LATE` | The settlement is still pending after its date. | Look for an email from Paystack about a hold, then contact their support. |
| `SETTLEMENT_FAILED` | Paystack marked this settlement as failed. | Check your payout account details in Paystack, then contact their support. |
| `SETTLEMENT_TOTAL_MISMATCH` | The payments in a settlement do not add up to its totals, with no known reason. | Download the settlement again. If it still does not add up, contact Paystack support. |
| `BANK_CREDIT_NOT_FOUND` | No single bank credit matches a settlement that Paystack says it paid. | Check that the bank file covers those dates, and whether the money came in parts. |
| `BANK_CREDIT_AMOUNT_MISMATCH` | A Paystack credit arrived, but its amount differs from the settlement. | Ask your bank about charges, then compare the settlement in Paystack. |

### Please review

| Code | What it means | What to do next |
| --- | --- | --- |
| `PAYMENT_REVERSED` | The payment was refunded or charged back. | Confirm that you expected this, then update the order. |
| `PAYMENT_STATUS_UNKNOWN` | The payment has a status this tool does not recognise. | Open the payment in Paystack to see what happened to it. |
| `PAYMENT_IN_MULTIPLE_SETTLEMENTS` | One payment is listed in more than one payout. | Check whether the payment was split with a subaccount. |
| `SETTLEMENT_PAYMENT_NOT_SUPPLIED` | A settlement lists a payment that is missing from the payments you supplied. | Export payments for a longer period, then run the check again. |
| `SETTLEMENT_NEEDS_REVIEW` | The settlement has deductions, splits or details this tool cannot confirm. | Open the settlement in Paystack and read its activity section. |
| `AMBIGUOUS_BANK_CREDIT` | More than one match is possible between settlements and bank credits. | Match these by hand. The tool does not pick one for you. |

### Not due yet

| Code | What it means | What to do next |
| --- | --- | --- |
| `PAYMENT_NOT_YET_SETTLED` | The payment succeeded and its payout is not due yet. | Nothing to do now. Check again after the due date. |
| `SETTLEMENT_PENDING` | Paystack has not paid this settlement out yet, and it is not overdue. | Nothing to do now. Check again after the settlement date. |
| `BANK_CREDIT_NOT_YET_DUE` | Paystack has paid the settlement, and your bank still has time to show it. | Nothing to do now. Check again after the date shown. |

## How it decides

- **An order is complete** only if nothing on its path has a problem or needs review.
- **A bank credit matches a settlement** when the amount is exactly the same, the date is in the
  window, and neither has another possible match. If there is any doubt, it picks neither and
  tells you.
- **Paystack's fee can be added to what the customer pays.** If the payment is the order total plus
  the fee, the order is treated as paid in full, and a note says how many orders this applies to. One
  kobo over is allowed, because [Paystack's formula](https://support.paystack.com/en/articles/2130306)
  adds it.
- **Something is late** only after its due date has passed. Until then it is "not due yet".

## What it does not check

**These parts of Paystack's documentation were not clear enough to build a rule on.** The tool asks
you to review them, or tells you here, instead of guessing.

- **Refunds and chargebacks taken from a payout.** Paystack takes these from a later payout, but
  does not say which field shows it. A settlement with deductions, or with two different payout
  figures, is marked "needs review" and its bank credit is not checked.
- **Partial refunds.** Paystack does not say how a partly refunded payment looks, so one can go
  unnoticed.
- **Payouts that arrive in parts.** Paystack says a payout can come in more than one batch. The tool
  looks for one credit with the full amount, so a payout in parts is reported as not found.
- **The unit of settlement amounts.** They are read as kobo, because the figures in Paystack's
  examples add up that way. The documentation does not say so directly.

It also does not:

- read PDF statements, or work with other payment providers
- check that Paystack charged the right fee
- check payouts to subaccounts, or payouts you keep in your Paystack balance
- tell a credit from a debit if your bank file puts both in one column without a minus sign

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please never post a real statement, customer detail or key.
To report a security problem, see [SECURITY.md](SECURITY.md).

[MIT licence](LICENSE)
