"use client";

import { useRef, useState } from "react";
import {
  ActionForm,
  SelectField,
  SubmitButton,
  TextField,
  CheckboxField,
  useFormState,
  type Option,
} from "@/components/form";
import { Button } from "@/components/ui/button";
import { IDLE, type ActionState } from "@/lib/action-state";
import { formatINR } from "@/lib/format";
import { toWire } from "@/lib/import-wire";
import type { PlanRow } from "@/lib/services/imports";
import { commitImportSliceAction, previewImportAction, type PreviewData } from "./actions";

const KIND_OPTIONS: Option[] = [
  { value: "bank", label: "Bank statement (CSV)" },
  { value: "razorpay", label: "Razorpay settlement report" },
  { value: "adsense", label: "YouTube AdSense monthly earnings" },
  { value: "studio", label: "YouTube Studio per-video metrics" },
];

interface AccountChoice {
  code: string;
  name: string;
  type: string;
  /** Lines on this account carry a member (2000, 3000, 3100). */
  perMember: boolean;
}

interface MemberChoice {
  id: string;
  name: string;
}

/** Rows are shown (and editable) up to this many; the rest import with their suggestions. */
const SHOWN_ROWS = 100;

const STATUS_TEXT: Record<string, string> = {
  new: "Will import",
  duplicate: "Already imported",
  skip: "Skipped",
  unmatched: "No matching video",
};

export function ImportWizard({
  accounts,
  members,
}: {
  accounts: AccountChoice[];
  members: MemberChoice[];
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState("bank");
  const [preview, setPreview] = useState<PreviewData | null>(null);
  /** The previewed rows with the user's edits; this is what gets committed, slice by slice. */
  const [rows, setRows] = useState<PlanRow[]>([]);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    created: number;
    error?: string;
    finished?: boolean;
  } | null>(null);

  const perMemberCodes = new Set(accounts.filter((a) => a.perMember).map((a) => a.code));
  const toSend = rows.filter((r) => r.status === "new");
  const missingMember = toSend.filter(
    (r) => preview?.plan.kind === "bank" && perMemberCodes.has(r.account ?? "") && !r.memberId,
  ).length;

  function onResult(state: ActionState) {
    if (state.ok) {
      const data = state.data as PreviewData;
      setPreview(data);
      setRows(data.plan.rows);
    } else {
      setPreview(null);
      setRows([]);
    }
    setProgress(null);
  }

  function editRow(index: number, patch: Partial<PlanRow>) {
    setRows((prev) => prev.map((r) => (r.index === index ? { ...r, ...patch } : r)));
  }

  async function commit() {
    const form = formRef.current;
    if (!form || !preview) return;
    const size = preview.sliceSize;
    const total = toSend.length;
    const shared = new FormData(form);
    let done = 0;
    let created = 0;
    setProgress({ done: 0, total, created: 0 });
    for (let at = 0; at < total; at += size) {
      const slice = toSend.slice(at, at + size);
      // Only this slice's rows travel; the CSV is never re-sent or re-parsed.
      const fd = new FormData();
      fd.set("kind", preview.plan.kind);
      fd.set("rows", JSON.stringify(slice.map(toWire)));
      fd.set("filename", preview.filename);
      fd.set("rowCount", String(preview.plan.counts.rows));
      if (at === 0) fd.set("first", "1");
      const studioDate = shared.get("studioDate");
      if (typeof studioDate === "string" && studioDate) fd.set("studioDate", studioDate);
      if (shared.get("createMissingVideos") === "on") fd.set("createMissingVideos", "on");
      const res = await commitImportSliceAction(IDLE, fd);
      if (!res.ok) {
        setProgress({ done, total, created, error: res.error ?? "Import failed" });
        return;
      }
      const d = res.data as { created: number };
      created += d.created;
      done += slice.length;
      setProgress({ done, total, created, ...(done >= total ? { finished: true } : {}) });
    }
    if (total === 0) setProgress({ done: 0, total: 0, created: 0, finished: true });
  }

  const accountOptions = accounts
    .filter((a) => a.code !== "1000")
    .map((a) => ({ value: a.code, label: `${a.code} ${a.name}` }));

  return (
    <div className="space-y-6">
      <ActionForm
        ref={formRef}
        action={previewImportAction}
        keepValues
        closeOnSuccess={false}
        onResult={onResult}
        className="max-w-xl"
      >
        <SelectField
          name="kind"
          label="What are you importing"
          options={KIND_OPTIONS}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setPreview(null);
            setRows([]);
          }}
        />
        <TextField
          name="file"
          label="CSV file"
          type="file"
          accept=".csv,text/csv"
          required
          hint="Up to 1 MB and 2,000 rows. Split bigger files."
        />
        {kind === "bank" && preview && preview.plan.kind === "bank" ? (
          <fieldset className="grid grid-cols-2 gap-3 rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-medium text-muted">Column mapping</legend>
            {(["date", "narration", "debit", "credit"] as const).map((k) => (
              <SelectField
                key={k}
                name={`map_${k}`}
                label={k[0]!.toUpperCase() + k.slice(1)}
                defaultValue={preview.plan.mapping[k] ?? ""}
                options={preview.plan.headers.map((h) => ({ value: h, label: h }))}
                placeholder="Choose column"
              />
            ))}
          </fieldset>
        ) : null}
        {kind === "studio" ? (
          <>
            <TextField
              name="studioDate"
              label="Date for these metrics (if the file has no date column)"
              type="date"
            />
            <CheckboxField
              name="createMissingVideos"
              label="Create videos that are not in Content yet"
            />
          </>
        ) : null}
        <div className="flex gap-2">
          <SubmitButton pendingLabel="Reading file">Preview</SubmitButton>
        </div>

        {preview ? (
          <PreviewTable
            plan={preview.plan}
            rows={rows}
            accountOptions={accountOptions}
            perMemberCodes={perMemberCodes}
            members={members}
            onEdit={editRow}
          />
        ) : null}
        {preview ? (
          <CommitBar
            toImport={toSend.length}
            missingMember={missingMember}
            progress={progress}
            onCommit={commit}
          />
        ) : null}
      </ActionForm>
    </div>
  );
}

function CommitBar({
  toImport,
  missingMember,
  progress,
  onCommit,
}: {
  toImport: number;
  missingMember: number;
  progress: {
    done: number;
    total: number;
    created: number;
    error?: string;
    finished?: boolean;
  } | null;
  onCommit: () => void;
}) {
  const { pending } = useFormState();
  const running = progress !== null && !progress.finished && !progress.error;
  return (
    <div className="space-y-2 border-t border-border pt-4">
      <Button
        type="button"
        variant="primary"
        disabled={
          pending || running || toImport === 0 || missingMember > 0 || progress?.finished === true
        }
        onClick={onCommit}
      >
        {running ? "Importing" : `Import ${toImport} ${toImport === 1 ? "row" : "rows"}`}
      </Button>
      {missingMember > 0 ? (
        <p role="alert" className="text-sm text-critical-text">
          {missingMember} {missingMember === 1 ? "row needs" : "rows need"} a member: choose one for
          each row posted to capital, drawings or reimbursements.
        </p>
      ) : null}
      {progress ? (
        <p
          role="status"
          className={progress.error ? "text-sm text-critical-text" : "text-sm text-muted"}
        >
          {progress.error
            ? `${progress.error}. ${progress.created} imported before the error; running the import again skips those.`
            : progress.finished
              ? `Done. ${progress.created} imported.`
              : `Importing, ${progress.done} of ${progress.total} rows sent.`}
        </p>
      ) : null}
    </div>
  );
}

function PreviewTable({
  plan,
  rows,
  accountOptions,
  perMemberCodes,
  members,
  onEdit,
}: {
  plan: PreviewData["plan"];
  rows: PlanRow[];
  accountOptions: Option[];
  perMemberCodes: ReadonlySet<string>;
  members: MemberChoice[];
  onEdit: (index: number, patch: Partial<PlanRow>) => void;
}) {
  const isBank = plan.kind === "bank";
  const shown = rows.slice(0, SHOWN_ROWS);
  const hidden = Math.max(0, rows.length - shown.length);
  const selectClass = "h-8 rounded-md border border-border-strong bg-surface px-1 text-xs";
  return (
    <div className="space-y-3">
      <p className="text-sm text-fg">
        {plan.counts.rows} rows: {plan.counts.toCreate} to import, {plan.counts.duplicates} already
        imported
        {plan.counts.skipped > 0 ? `, ${plan.counts.skipped} skipped` : ""}.
      </p>
      {plan.problems.length > 0 ? (
        <details className="rounded-md border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-warning-text">
          <summary>{plan.problems.length} rows could not be read</summary>
          <ul className="mt-1 list-disc pl-5">
            {plan.problems.slice(0, 20).map((p) => (
              <li key={`${p.line}-${p.message}`}>
                Line {p.line}: {p.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {plan.needsDate ? (
        <p className="text-sm text-muted">
          This file has no date column. Choose a date above, then preview again.
        </p>
      ) : null}
      <div className="max-h-96 overflow-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 bg-raised text-left text-xs text-muted">
            <tr>
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Description</th>
              <th className="px-3 py-2 text-right">
                {plan.kind === "studio" ? "Views" : "Amount"}
              </th>
              {isBank ? <th className="px-3 py-2">Account</th> : null}
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {shown.map((r) => (
              <tr key={r.index} className={r.status === "duplicate" ? "text-subtle" : ""}>
                <td className="whitespace-nowrap px-3 py-1.5">{r.date}</td>
                <td className="px-3 py-1.5">{r.description}</td>
                <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums">
                  {plan.kind === "studio"
                    ? r.amount
                    : `${r.direction === "debit" ? "-" : ""}${formatINR(r.amount)}`}
                </td>
                {isBank ? (
                  <td className="px-3 py-1.5">
                    {r.status === "duplicate" ? null : (
                      <div className="flex flex-col gap-1">
                        <select
                          value={r.status === "skip" ? "skip" : (r.account ?? "")}
                          onChange={(e) => {
                            const account = e.target.value;
                            onEdit(
                              r.index,
                              account === "skip"
                                ? { status: "skip" }
                                : {
                                    status: "new",
                                    account,
                                    ...(perMemberCodes.has(account) ? {} : { memberId: null }),
                                  },
                            );
                          }}
                          aria-label={`Account for line ${r.line}`}
                          className={`${selectClass} w-44`}
                        >
                          {accountOptions.map((o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          ))}
                          <option value="skip">Skip this row</option>
                        </select>
                        {r.status !== "skip" && perMemberCodes.has(r.account ?? "") ? (
                          <select
                            value={r.memberId ?? ""}
                            onChange={(e) => onEdit(r.index, { memberId: e.target.value || null })}
                            aria-label={`Member for line ${r.line}`}
                            aria-invalid={!r.memberId}
                            className={`${selectClass} w-44 ${r.memberId ? "" : "border-critical"}`}
                          >
                            <option value="">Choose a member</option>
                            {members.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.name}
                              </option>
                            ))}
                          </select>
                        ) : null}
                      </div>
                    )}
                  </td>
                ) : null}
                <td className="whitespace-nowrap px-3 py-1.5 text-xs">
                  {r.note ?? STATUS_TEXT[r.status]}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hidden > 0 ? (
        <p className="text-xs text-muted">
          Showing the first {shown.length} rows. The other {hidden} are imported with their
          suggested accounts.
        </p>
      ) : null}
    </div>
  );
}
