# Monthly close

Do this in the **first week of each month** for the month that just ended. It takes about 2 to 3 hours. Keep it on the calendar.

## Checklist

- [ ] **1. Import the bank statement.** Go to `/finance/import`, choose **Bank statement (CSV)**, upload the CSV export for last month, check the suggested accounts in the preview, and confirm. Re-importing rows already imported is safe: they are shown as duplicates.
- [ ] **2. Import Razorpay settlements.** Razorpay pays out in batches (settlements). Import the **Razorpay settlement report** at `/finance/import` (or `pnpm ops import razorpay <file>`), then check each settlement total against the bank credit. Payments themselves arrive automatically through the webhook.
- [ ] **3. Check receipts.** In the **Ledger** tab of `/finance`, entries with a receipt show a **Receipt** link. Scan the month for expenses without one and find the bill or invoice. Receipts can only be attached when an entry is added, so if one is missing, reverse the entry (**Reverse**) and add it again with the receipt. Expenses without receipts cannot support GST claims.
- [ ] **4. Review catch-all items.** Filter the ledger by the **Other** expense account (and bank charges you imported as "other"). If an entry belongs elsewhere, reverse it and re-enter it with the right account. Ask the partner who paid if you are not sure.
- [ ] **5. Check the GST summary and hand it to the CA.** Open the **GST** tab in `/finance` (it needs GST switched on in **Settings**). Check the output tax (on income), input tax (on expenses), and the net payable. Send the summary to the CA. Do not file anything yourself unless the CA asks you to.
- [ ] **6. Review the P&L.** Open the **Profit and loss** tab. Check revenue, expenses, net profit, and margin against last month. Note any cost that rose sharply (cost growth by category, see `docs/business/kpis.md`).
- [ ] **7. Review contributions.** Open `/contributions`. Check that all work hours for the month are logged (see `log-work.md`). Check that the profit shares (set by the owner in **Team**) match the partnership deed. Contribution figures never change the split.
- [ ] **8. Settle reimbursements.** Open the **Member balances** tab in `/finance`: **Reimbursable** shows what the business owes each founder who paid personally. Pay them back by bank transfer, then click **Reimburse** and record it. Do not leave reimbursements open beyond the month.
- [ ] **9. Export the CSV for the CA.** In `/finance`, choose **Export CSV** (one file per financial year, `ledger-<fy>.csv`; filter by month in the spreadsheet). Send it to the CA with the bank statement and the GST summary.
- [ ] **10. Note what changed.** Write three bullets in your shared notes: what went well, what cost more than expected, and one thing to test next month. Add the test as an idea in `/insights`.

## Who does what

| Step   | Owner                   | Backup                          |
| ------ | ----------------------- | ------------------------------- |
| 1 to 4 | Finance owner (partner) | Any founder with Finance access |
| 5      | Finance owner           | CA receives the file            |
| 6 to 8 | All partners            | —                               |
| 9      | Finance owner           | —                               |

## Done means

- Every bank line and Razorpay settlement is matched.
- No uncategorised items remain for the month.
- The GST summary and the CSV are with the CA.
- Reimbursements are settled or have a date in the calendar.

If any step is blocked, raise it in the Monday review (`weekly-insights-review.md`), for example as an insight or a task.
