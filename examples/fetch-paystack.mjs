// Saves your Paystack payments and settlements for a period, ready for the check.
//
//   node --env-file=.env fetch-paystack.mjs 2026-12-01 2026-12-28 my-folder
//
// Your secret key is read here, in your own script, from PAYSTACK_SECRET_KEY in a .env file.
// paystack-recon never sees it. Keep the .env file and the saved data out of your repository.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fetchPaystackData } from 'paystack-recon/fetch';

const [from, to, folder = '.'] = process.argv.slice(2);
const key = process.env.PAYSTACK_SECRET_KEY;
if (!from || !to || !key) {
  console.error('Give a first and last date, and set PAYSTACK_SECRET_KEY in your .env file.');
  process.exit(1);
}

let requests = 0;
try {
  const { transactions, settlements } = await fetchPaystackData({
    from,
    to,
    request: (path) => {
      requests++;
      return fetch(`https://api.paystack.co${path}`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(30_000),
      });
    },
  });

  writeFileSync(join(folder, 'transactions.json'), JSON.stringify(transactions, null, 2));
  writeFileSync(join(folder, 'settlements.json'), JSON.stringify(settlements, null, 2));
  console.log(
    `Saved ${transactions.length} payments and ${settlements.length} settlements, using ${requests} requests.`,
  );
} catch (error) {
  console.error(error.message);
  if (error.cause) console.error('Cause:', error.cause);
  process.exitCode = 1;
}
