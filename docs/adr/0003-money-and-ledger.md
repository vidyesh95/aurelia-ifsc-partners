# 0003: Money and ledger

- **Status**: Accepted
- **Date**: 2026-12-16

## Context

The Ops Hub records income, expenses, GST, reimbursements, and the profit split between partners. Floating-point money causes rounding errors. The business is in India, uses the Indian financial year, and files GST. The ledger must be auditable and must not double-count when the same payment is imported twice (for example, a webhook retry or a re-imported CSV).

## Decision

### Integer paise

- All money is stored as **integer paise** (INR × 100). ₹118.00 is stored as `11800`.
- Floats are never used for money, in storage or in calculations.
- Rounding happens once, at the point of tax calculation, and the rule is written in the code (`packages/core`).
- Display converts paise to rupees only at the UI layer.

### Double-entry under simple forms

- The ledger is double-entry: every entry has debits and credits that balance.
- The user does not see the journal. They enter a simple form (amount, GST, category, paid by). The system creates the balanced entries behind it.
- Every entry must balance before it is saved. An unbalanced entry is rejected.

### Stable chart-of-accounts codes

- Accounts have **stable codes** (for example, a code for bank, a code for income by category, a code for GST payable). Codes never change once used. New accounts get new codes.
- Renaming an account changes its label, not its code. Reports refer to codes.
- Each category maps to one account code.

### GST handling

- Each entry records the taxable value (in paise), the GST rate, and the GST split (CGST + SGST for intra-state, IGST for inter-state).
- Inclusive and exclusive amounts are converted once, at entry. The stored record keeps the original inclusive amount and the derived taxable value.
- Input tax credit (ITC) is tracked separately from the expense itself, and only where a valid tax invoice is attached.
- The GST summary is calculated from these records and handed to the CA. The system does not file returns.

### Idempotent `external_ref`

- Every imported or webhook-created entry has an `external_ref` (for example, the Razorpay payment ID, the bank UTR, or the AdSense row key).
- The database enforces that an `external_ref` is unique for its source. A repeated webhook or re-imported CSV is ignored, not duplicated.
- Refunds are separate entries that reference the original payment.

### Profit split by partnership `profit_share_bp`

- Profit is split by each partner's `profit_share_bp` (basis points, 10000 = 100%). The total across partners must be 10000.
- The split must match the partnership deed or LLP agreement.
- **Profit is never split by a contribution score.** Work hours and deliverables are recorded for transparency and for the contribution report. They do not change the payout.

## Consequences

- Positive: no floating-point errors, no double counting, a clear audit trail, and a split that matches the legal agreement.
- Negative: the simple forms hide complexity, so bugs in the posting rules are harder to see. Tests must cover the posting rules (see `0004-testing.md`).
- Watch: any change to a chart-of-accounts code is a breaking change to historical reports. Add a new code and migrate with a documented mapping instead.
