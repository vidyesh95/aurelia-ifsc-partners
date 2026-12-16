"use client";

import {
  formatINR,
  fromExclusive,
  fromInclusive,
  GST_RATES_BP,
  parseRupees,
  split,
  todayIST,
} from "@aurelia/core";
import { useState } from "react";
import {
  ActionForm,
  CheckboxField,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
  type Option,
} from "@/components/form";
import {
  addExpenseAction,
  addIncomeAction,
  capitalInAction,
  drawingAction,
  reimburseAction,
} from "./actions";

export interface Lookups {
  accounts: Array<{ code: string; name: string; type: string; group: string }>;
  members: Array<{ id: string; name: string }>;
  products: Array<{ id: string; name: string }>;
  gstRegistered: boolean;
  /** False when R2 is not bound: the receipt upload field is hidden. */
  receiptsEnabled: boolean;
}

/**
 * Hidden idempotency token. It is made once when the form mounts (sheets mount their content on
 * open), so a double click or a retry after a lost response posts one entry: the server turns
 * it into `externalRef = manual:<nonce>` and the ledger rejects the duplicate.
 */
function NonceField() {
  const [nonce] = useState(() => crypto.randomUUID());
  return <input type="hidden" name="nonce" value={nonce} />;
}

const RATE_OPTIONS: Option[] = GST_RATES_BP.map((bp) => ({
  value: String(bp),
  label: `${bp / 100}%`,
}));
const SUPPLY_OPTIONS: Option[] = [
  { value: "intra", label: "Same state (CGST + SGST)" },
  { value: "inter", label: "Other state (IGST)" },
];

/** Live "what will be booked" line so nobody posts a wrong GST split by accident. */
function GstPreview({
  amount,
  rateBp,
  inclusive,
  supply,
}: {
  amount: string;
  rateBp: number;
  inclusive: boolean;
  supply: "intra" | "inter";
}) {
  let paise: number;
  try {
    paise = parseRupees(amount);
  } catch {
    return null;
  }
  if (paise <= 0) return null;
  const { taxable, tax } = inclusive
    ? fromInclusive(paise, rateBp)
    : { taxable: paise, tax: fromExclusive(paise, rateBp).tax };
  const heads = split(tax, supply);
  const taxText =
    tax === 0
      ? "no GST"
      : supply === "intra"
        ? `CGST ${formatINR(heads.cgst)} + SGST ${formatINR(heads.sgst)}`
        : `IGST ${formatINR(heads.igst)}`;
  return (
    <p className="rounded-md bg-raised px-3 py-2 text-xs text-muted" aria-live="polite">
      Books {formatINR(taxable)} before tax and {taxText}. Total {formatINR(taxable + tax)}.
    </p>
  );
}

function GstFields({ kind, amount }: { kind: "expense" | "income"; amount: string }) {
  const [rate, setRate] = useState("1800");
  const [inclusive, setInclusive] = useState(true);
  const [supply, setSupply] = useState<"intra" | "inter">("intra");
  return (
    <fieldset className="space-y-3 rounded-md border border-border p-3">
      <legend className="px-1 text-xs font-medium text-muted">GST</legend>
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          name="gstRateBp"
          label="GST rate"
          options={RATE_OPTIONS}
          value={rate}
          onChange={(e) => setRate(e.target.value)}
        />
        <SelectField
          name="supply"
          label="Supply"
          options={SUPPLY_OPTIONS}
          value={supply}
          onChange={(e) => setSupply(e.target.value as "intra" | "inter")}
        />
      </div>
      <CheckboxField
        name="amountIncludesGst"
        label="Amount includes GST"
        checked={inclusive}
        onChange={(e) => setInclusive(e.target.checked)}
      />
      {kind === "expense" ? (
        <CheckboxField
          name="claimInputCredit"
          label="Claim input tax credit"
          hint="Untick if the GST on this bill cannot be claimed."
          defaultChecked
        />
      ) : null}
      <GstPreview amount={amount} rateBp={Number(rate)} inclusive={inclusive} supply={supply} />
    </fieldset>
  );
}

function accountOptions(l: Lookups, type: "expense" | "income"): Option[] {
  return l.accounts
    .filter((a) => a.type === type)
    .map((a) => ({ value: a.code, label: `${a.code} ${a.name}` }));
}

export function ExpenseForm({ lookups }: { lookups: Lookups }) {
  const [amount, setAmount] = useState("");
  const paidBy: Option[] = [
    { value: "business", label: "The business (bank)" },
    ...lookups.members.map((m) => ({ value: m.id, label: `${m.name} (out of pocket)` })),
  ];
  return (
    <ActionForm action={addExpenseAction}>
      <NonceField />
      <TextField
        name="date"
        label="Date"
        type="date"
        defaultValue={todayIST()}
        max={todayIST()}
        required
      />
      <TextField
        name="amountRupees"
        label="Amount (rupees)"
        inputMode="decimal"
        placeholder="11800"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        required
        autoComplete="off"
      />
      {lookups.gstRegistered ? <GstFields kind="expense" amount={amount} /> : null}
      <SelectField
        name="expenseAccount"
        label="Expense account"
        options={accountOptions(lookups, "expense")}
        placeholder="Choose an account"
        required
      />
      <SelectField name="paidBy" label="Paid by" options={paidBy} />
      <SelectField
        name="productId"
        label="Product (optional)"
        options={lookups.products.map((p) => ({ value: p.id, label: p.name }))}
        placeholder="Not tied to a product"
      />
      <TextAreaField name="memo" label="What was it for" required maxLength={300} />
      {lookups.receiptsEnabled ? (
        <TextField
          name="receipt"
          label="Receipt (optional)"
          type="file"
          accept="image/*,application/pdf"
          hint="Image or PDF, up to 10 MB."
        />
      ) : null}
      <SubmitButton>Record expense</SubmitButton>
    </ActionForm>
  );
}

export function IncomeForm({ lookups }: { lookups: Lookups }) {
  const [amount, setAmount] = useState("");
  return (
    <ActionForm action={addIncomeAction}>
      <NonceField />
      <TextField
        name="date"
        label="Date"
        type="date"
        defaultValue={todayIST()}
        max={todayIST()}
        required
      />
      <TextField
        name="amountRupees"
        label="Amount (rupees)"
        inputMode="decimal"
        placeholder="11800"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        required
        autoComplete="off"
      />
      {lookups.gstRegistered ? <GstFields kind="income" amount={amount} /> : null}
      <SelectField
        name="revenueAccount"
        label="Revenue account"
        options={accountOptions(lookups, "income")}
        placeholder="Choose an account"
        required
      />
      <SelectField
        name="productId"
        label="Product (optional)"
        options={lookups.products.map((p) => ({ value: p.id, label: p.name }))}
        placeholder="Not tied to a product"
      />
      <TextAreaField name="memo" label="Description" required maxLength={300} />
      {lookups.receiptsEnabled ? (
        <TextField
          name="receipt"
          label="Invoice or proof (optional)"
          type="file"
          accept="image/*,application/pdf"
          hint="Image or PDF, up to 10 MB."
        />
      ) : null}
      <SubmitButton>Record income</SubmitButton>
    </ActionForm>
  );
}

const MEMBER_MONEY = {
  capital: { action: capitalInAction, submit: "Record capital in", account: "depositAccount" },
  drawing: { action: drawingAction, submit: "Record drawing", account: "fromAccount" },
  reimburse: { action: reimburseAction, submit: "Record reimbursement", account: "fromAccount" },
} as const;

export function MemberMoneyForm({
  lookups,
  mode,
}: {
  lookups: Lookups;
  mode: "capital" | "drawing" | "reimburse";
}) {
  const cfg = MEMBER_MONEY[mode];
  const cashAccounts = lookups.accounts
    .filter((a) => a.type === "asset" && (a.code === "1000" || a.code === "1010"))
    .map((a) => ({ value: a.code, label: `${a.code} ${a.name}` }));
  return (
    <ActionForm action={cfg.action}>
      <NonceField />
      <TextField
        name="date"
        label="Date"
        type="date"
        defaultValue={todayIST()}
        max={todayIST()}
        required
      />
      <SelectField
        name="memberId"
        label={mode === "drawing" ? "Partner" : "Member"}
        options={lookups.members.map((m) => ({ value: m.id, label: m.name }))}
        placeholder="Choose a member"
        required
      />
      <TextField
        name="amountRupees"
        label="Amount (rupees)"
        inputMode="decimal"
        required
        autoComplete="off"
      />
      {cashAccounts.length > 1 ? (
        <SelectField
          name={cfg.account}
          label={mode === "capital" ? "Deposited to" : "Paid from"}
          options={cashAccounts}
          defaultValue="1000"
        />
      ) : null}
      <TextField name="memo" label="Note (optional)" maxLength={300} />
      {mode === "drawing" ? (
        <p className="text-xs text-muted">
          A drawing is money a partner takes out of the business. It is booked to Partner drawings
          against that partner and is not an expense.
        </p>
      ) : null}
      <SubmitButton>{cfg.submit}</SubmitButton>
    </ActionForm>
  );
}
