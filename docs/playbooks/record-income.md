# Record income

Income comes in three ways. Most of it should arrive automatically. Check that it did.

## 1. Razorpay payments (automatic)

- When a customer pays through Razorpay (for example, a Premium subscription or a cohort seat), the Razorpay webhook sends the payment to the Ops Hub.
- The Ops Hub creates the income entry for you. Check it in **Finance** (`/finance`).
- Refunds also arrive automatically. A refund appears as a reversal, not as a deletion.
- Do not add a manual entry for a payment that Razorpay already recorded. That would count it twice.

**What to check each week:**

- Open `/finance` (**Ledger** tab) and filter by source = razorpay.
- Count the payments against the Razorpay dashboard for the same days.
- If a payment is missing, check the webhook status (ask a developer) before adding anything by hand.
- Razorpay **settlement** files (the payouts to the bank) are imported separately: `pnpm ops import razorpay settlements.csv` (it shows a dry run first; add `--yes` to import), or **Finance → Import** with **Razorpay settlement report**. Each settlement is only ever recorded once.

## 2. Manual income

Use this for income that does not come through Razorpay: cash, bank transfer, a direct sponsorship, a workshop paid by cheque, or an affiliate payout.

1. Go to **Finance** (`/finance`) and click **Add income**.
2. Fill in:
   - **Amount (rupees)**: the amount received.
   - **GST rate** and **Amount includes GST**: follow the invoice you issued. Income from a service you supplied usually carries GST.
   - **Revenue account**: for example, sponsorship, live classes, affiliate, other.
   - **Date**: the date the money arrived.
   - **What was it for**: a short description. Put the bank UTR, cheque number or invoice number here or in the reference, so you can match the bank statement later.
3. Attach the invoice you issued in **Invoice or proof (optional)**, if there is one.
4. Click **Save**.

From the command line (partner role):

```sh
pnpm ops add income --amount 25000 --gst 18 --category sponsorship --memo "Sponsor invoice 12" --ref UTR123456
```

`--category` is `subscriptions`, `one-time`, `live`, `adsense`, `sponsorship`, `affiliate` or `other` (or a 4-digit income account code). The other flags work as in `record-expense.md` (`--excl`, `--inter`, `--date`, `--ref`), plus `--product <id>`. The same `--ref` is recorded only once.

## 3. YouTube AdSense (CSV import)

AdSense pays into your bank account, but the detail is in the AdSense report. Import the report so each month's ad income is recorded.

1. In AdSense, download the **monthly payments** or **monthly earnings** report as CSV.
2. In the Ops Hub, go to **Finance → Import** (`/finance/import`).
3. Under **What are you importing**, choose **YouTube AdSense monthly earnings** and upload the CSV.
4. Review the preview: the dates and amounts should match AdSense.
5. Confirm the import.

**Tips:**

- Import each month once. Rows are keyed by month (`youtube:<month>`), so importing the same file again is shown as "already imported" and does not double it.
- AdSense income is usually not charged GST in the same way as course fees. Ask your CA how to record it.

## Checks

- [ ] Razorpay income for the week matches the Razorpay dashboard.
- [ ] Manual income has a reference and an invoice where one was issued.
- [ ] AdSense is imported for last month.
- [ ] No income is entered twice.
