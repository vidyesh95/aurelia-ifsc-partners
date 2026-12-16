"use client";

import { ActionForm, CheckboxField, SelectField, SubmitButton, TextField } from "@/components/form";
import { saveMemberAction, saveProfitSharesAction } from "./actions";

export interface MemberRow {
  id: string;
  name: string;
  email: string | null;
  role: string;
  type: string;
  active: boolean;
  joinedOn: string | null;
  profitShareBp: number | null;
}

const ROLES = ["owner", "partner", "member", "viewer"].map((r) => ({
  value: r,
  label: r[0]!.toUpperCase() + r.slice(1),
}));
const TYPES = [
  { value: "partner", label: "Partner" },
  { value: "employee", label: "Employee" },
  { value: "contractor", label: "Contractor" },
];

export function MemberForm({ member }: { member?: MemberRow }) {
  return (
    <ActionForm action={saveMemberAction}>
      {member ? <input type="hidden" name="memberId" value={member.id} /> : null}
      <TextField name="name" label="Name" defaultValue={member?.name ?? ""} required />
      <TextField
        name="email"
        label="Email"
        type="email"
        defaultValue={member?.email ?? ""}
        required
        hint="Must match the email they sign in with."
      />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          name="role"
          label="Access role"
          options={ROLES}
          defaultValue={member?.role ?? "member"}
        />
        <SelectField
          name="type"
          label="Type"
          options={TYPES}
          defaultValue={member?.type ?? "contractor"}
        />
      </div>
      <TextField
        name="joinedOn"
        label="Joined (optional)"
        type="date"
        defaultValue={member?.joinedOn ?? ""}
      />
      <CheckboxField name="active" label="Active" defaultChecked={member?.active ?? true} />
      <SubmitButton>{member ? "Save member" : "Add member"}</SubmitButton>
    </ActionForm>
  );
}

export function ProfitSharesForm({ members }: { members: MemberRow[] }) {
  return (
    <ActionForm action={saveProfitSharesAction}>
      <p className="text-sm text-muted">
        Percentages must total exactly 100. All changes save together or not at all.
      </p>
      {members.map((m) => (
        <TextField
          key={m.id}
          name={`share_${m.id}`}
          label={`${m.name} (%)`}
          inputMode="decimal"
          defaultValue={String((m.profitShareBp ?? 0) / 100)}
          autoComplete="off"
        />
      ))}
      <SubmitButton>Save profit shares</SubmitButton>
    </ActionForm>
  );
}
