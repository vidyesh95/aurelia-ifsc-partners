"use client";

import { GST_STATES } from "@aurelia/core";
import { ActionForm, CheckboxField, SelectField, SubmitButton, TextField } from "@/components/form";
import { saveBudgetsAction } from "../finance/actions";
import { saveProductAction, saveSettingsAction } from "./actions";

export function BusinessForm({
  settings,
}: {
  settings: {
    businessName: string;
    gstRegistered: boolean;
    gstin: string | null;
    homeStateCode: string | null;
    gstFiling: string;
  };
}) {
  return (
    <ActionForm action={saveSettingsAction} closeOnSuccess={false} className="max-w-xl">
      <TextField
        name="businessName"
        label="Business name"
        defaultValue={settings.businessName}
        maxLength={120}
      />
      <CheckboxField
        name="gstRegistered"
        label="GST registered"
        defaultChecked={settings.gstRegistered}
        hint="When on, new entries book GST and input credit."
      />
      <TextField
        name="gstin"
        label="GSTIN"
        defaultValue={settings.gstin ?? ""}
        maxLength={15}
        placeholder="15 characters"
      />
      <SelectField
        name="homeStateCode"
        label="Home state"
        options={GST_STATES.map((s) => ({ value: s.code, label: `${s.code} ${s.name}` }))}
        placeholder="Choose a state"
        defaultValue={settings.homeStateCode ?? ""}
      />
      <SelectField
        name="gstFiling"
        label="Filing frequency"
        options={[
          { value: "monthly", label: "Monthly" },
          { value: "qrmp", label: "Quarterly (QRMP)" },
        ]}
        defaultValue={settings.gstFiling}
      />
      <SubmitButton>Save settings</SubmitButton>
    </ActionForm>
  );
}

export interface ProductRow {
  id: string;
  kind: string;
  name: string;
  pricePaise: number | null;
  active: boolean;
}

export function ProductForm({ product }: { product?: ProductRow }) {
  return (
    <ActionForm action={saveProductAction}>
      {product ? <input type="hidden" name="productId" value={product.id} /> : null}
      <TextField
        name="name"
        label="Name"
        defaultValue={product?.name ?? ""}
        required
        maxLength={120}
      />
      <SelectField
        name="kind"
        label="Kind"
        options={[
          { value: "course", label: "Course" },
          { value: "plan", label: "Subscription plan" },
          { value: "live_class", label: "Live class" },
          { value: "channel", label: "Channel" },
          { value: "other", label: "Other" },
        ]}
        defaultValue={product?.kind ?? "course"}
      />
      <TextField
        name="priceRupees"
        label="List price in rupees (optional)"
        inputMode="decimal"
        defaultValue={product?.pricePaise != null ? String(product.pricePaise / 100) : ""}
        autoComplete="off"
      />
      <CheckboxField name="active" label="Active" defaultChecked={product?.active ?? true} />
      <SubmitButton>{product ? "Save product" : "Add product"}</SubmitButton>
    </ActionForm>
  );
}

export function BudgetGrid({
  fy,
  months,
  accounts,
  values,
}: {
  fy: string;
  months: Array<{ key: string; label: string }>;
  accounts: Array<{ code: string; name: string }>;
  /** key `${month}|${code}` -> rupees text */
  values: Record<string, string>;
}) {
  return (
    <ActionForm action={saveBudgetsAction} closeOnSuccess={false}>
      <input type="hidden" name="fy" value={fy} />
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Monthly budget per expense account, in rupees</caption>
          <thead>
            <tr className="border-b border-border bg-raised text-left text-xs text-muted">
              <th scope="col" className="sticky left-0 bg-raised px-3 py-2">
                Account
              </th>
              {months.map((m) => (
                <th key={m.key} scope="col" className="px-2 py-2 text-right">
                  {m.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {accounts.map((a) => (
              <tr key={a.code}>
                <th
                  scope="row"
                  className="sticky left-0 whitespace-nowrap bg-surface px-3 py-1.5 text-left font-medium"
                >
                  {a.code} {a.name}
                </th>
                {months.map((m) => (
                  <td key={m.key} className="px-1 py-1">
                    <input
                      name={`b|${m.key}|${a.code}`}
                      defaultValue={values[`${m.key}|${a.code}`] ?? ""}
                      inputMode="decimal"
                      aria-label={`${a.name} budget for ${m.label}`}
                      className="h-8 w-20 rounded border border-border-strong bg-surface px-1.5 text-right text-xs tabular-nums"
                    />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <SubmitButton>Save budgets</SubmitButton>
    </ActionForm>
  );
}
