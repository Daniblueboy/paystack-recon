# Contributing

Bug reports and small fixes are welcome. For anything larger, please open an issue first.

## Use invented data only

Never post a real bank statement, order list, customer detail, Paystack export or key, in an issue
or in a test. Change the amounts, dates, names and references, and check that the problem still
happens. The files in `examples/palm-and-thread` are a good starting point.

## What fits

This tool answers one question: did each order paid through Paystack reach the bank, and if not,
where did it stop? General matching, other payment providers, PDF statements, dashboards and
databases are outside it.

If you know how Paystack handles something listed under "What it does not check" in the README,
please share it, with a link to where Paystack says so.

## Set up

You need Node.js 22.18 or newer, because the tests run the TypeScript files directly.

```sh
npm ci
npm test
```

Before you open a pull request, run what the automated checks run:

```sh
npm run lint
npm run typecheck
npm test
npm run check:package
```

`npm run format` fixes most lint problems. `npm run -s sample` shows the report for the example shop.

## Rules for the code

- Write a test first, and see it fail for the reason you expect.
- Amounts are whole numbers in the smallest unit. Never use decimals for money.
- `src/reconcile.ts` and what it imports must not read files, the network or the clock.
- If the data leaves any doubt, report it. Never pick a match or fill in a value.
- An issue code needs an entry in `src/codes.ts`, a test in `test/issue-codes.test.ts` and a row in
  the README. A test checks that the README matches.
- Do not add a runtime dependency without discussing it first.
