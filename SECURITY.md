# Security

## Report a problem

Please do not open a public issue. On GitHub, open the **Security and quality** tab and choose
**Report a vulnerability**. Only the maintainer can see it.

Use invented data to show the problem. Never include a real key, statement or customer detail.

Fixes are made to the latest version only.

## What counts

- An order reported as complete when the data does not prove it.
- A report file that can run a formula when it is opened in a spreadsheet.
- Customer or card details, or a secret key, that end up in a file, a message or an error.
- Data sent anywhere other than through the request function you supply.

## Your Paystack secret key

This library never asks for your key, stores it or logs it. Your own request function adds it. If a
key has been shared by mistake, replace it in your Paystack dashboard at once.
