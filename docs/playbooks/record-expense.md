# Record an expense

Use this every time the business pays for something: software, ads, equipment, travel, professional fees, payment fees.

## Option A: in the dashboard (recommended)

1. Open the Ops Hub and go to **Finance** (`/finance`). You need the **partner** role (see `add-member.md`).
2. Click **Add expense**.
3. Fill in:
   - **Amount (rupees)**: the total you paid, as shown on the bill.
   - **GST rate**: the GST rate on the bill (for example, 18). Use 0 if there is no GST. GST fields only matter when GST is switched on in **Settings**; otherwise the whole amount is booked as the expense.
   - **Amount includes GST**: tick it if the bill total already includes GST (most bills). Leave it unticked only if the bill shows GST added on top of a base amount.
   - **Supply**: **Same state (CGST + SGST)** or **Other state (IGST)**.
   - **Claim input tax credit**: leave ticked when you hold a valid tax invoice; untick it for GST you cannot claim.
   - **Expense account**: pick the closest one (for example, software, ads, professional fees, payment fees). If nothing fits, pick **Other** and tell the monthly-close owner.
   - **What was it for**: a short description.
   - **Date**: the date on the bill, not the date you entered it.
   - **Paid by**: choose **The business (bank)** if the business account paid. Choose the founder's name if a founder paid personally (see below).
4. Attach the receipt or tax invoice in **Receipt (optional)** (PDF or photo). A GST expense needs the invoice to claim input tax credit. A receipt can only be attached when you add the expense.
5. Click **Save**.

### If a founder paid personally

- Choose that founder in **Paid by**.
- The Ops Hub records the expense and creates a **reimbursement owed** to that founder.
- The business owes them that amount until it is paid. It is not a gift and it is not profit.
- When the business pays them back, click **Reimburse** in **Finance** (**Reimburse a member**) so the amount owed goes down. See `monthly-close.md`.

## Option B: from the command line

Use this if you are comfortable with the terminal, or when a developer is helping you.

```sh
pnpm ops add expense --amount 11800 --gst 18 --category software --memo "Figma annual plan" --ref inv-2041
```

- `--amount` (required): the total on the bill, in **rupees** (for example `11800` or `1180.50`).
- `--memo` (required): what it was for.
- `--category` (required): `software`, `production`, `equipment`, `cloudflare`, `hosting`, `ads`, `marketing`, `contractors`, `salaries`, `fees`, `compliance`, `bank` or `other`, or a 4-digit expense account code.
- `--gst`: the GST rate in percent (`0`, `5`, `18` or `40`). The amount **includes** GST unless you add `--excl`. `--inter` marks an other-state supply (IGST). `--no-itc` stops the GST being claimed as input credit.
- `--paid-by`: `business` (the default) or the **email** of the member who paid (as listed in **Team**, `/team`). That member is then owed a reimbursement.
- `--date YYYY-MM-DD`: the bill date (default: today, IST).
- `--ref`: a reference such as the invoice number. Running the same command again with the same `--ref` records nothing and prints "Already recorded".

The CLI does not upload receipts, and it needs the **partner** role. The dashboard is the place for the receipt, and it can only be attached when the expense is added, so use the dashboard when you have a receipt to attach.

## Checks before you finish

- [ ] The amount matches the bill.
- [ ] The GST rate and inclusive/exclusive choice match the bill.
- [ ] The receipt or invoice is attached.
- [ ] **Paid by** is correct (business or the right founder).
- [ ] The category is not "Other" if you know the right one.

## Common mistakes

- Entering the amount before GST when the bill shows GST included. Tick **Amount includes GST** in that case.
- Forgetting the receipt. Without a tax invoice, the GST cannot be claimed.
- Recording a personal purchase as a business expense. Only record business costs.
