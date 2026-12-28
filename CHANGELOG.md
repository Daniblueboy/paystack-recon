# Changelog

Versions follow [semantic versioning](https://semver.org). Removing an issue code, or changing what
one means, counts as a breaking change.

## 0.1.0 (not released yet)

The first version.

- `reconcile` traces each order to its Paystack payment, settlement and bank credit, and reports
  where it stopped, using 22 issue codes.
- The `paystack-recon` command reads CSV and JSON files, and saves the report as CSV.
- `paystack-recon/fetch` reads every page of your payments and settlements from Paystack.

Payments from a Paystack test account have been fetched and checked. Everything else was tested with
invented data, not with a real settlement or bank statement.
