"use client";

import { useActionState } from "react";
import { ActionForm, SelectField, SubmitButton, TextAreaField, TextField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { IDLE } from "@/lib/action-state";
import {
  convertIdeaAction,
  generateInsightsAction,
  ideaStatusAction,
  saveIdeaAction,
  triageInsightAction,
} from "./actions";

export interface IdeaRow {
  id: string;
  title: string;
  description: string | null;
  category: string;
  impact: number;
  confidence: number;
  ease: number;
  score: number | null;
  status: string;
  result: string | null;
  source: string;
  taskId: string | null;
  expectedValuePaise: number | null;
}

export const IDEA_STATUS = [
  { value: "suggested", label: "Suggested" },
  { value: "backlog", label: "Backlog" },
  { value: "testing", label: "Testing" },
  { value: "won", label: "Won" },
  { value: "lost", label: "Lost" },
  { value: "dropped", label: "Dropped" },
];

export function TriageButtons({ insightId, status }: { insightId: string; status: string }) {
  const [state, action, pending] = useActionState(triageInsightAction, IDLE);
  const items: Array<[string, string]> = [
    ["acked", "Acknowledge"],
    ["actioned", "Actioned"],
    ["dismissed", "Dismiss"],
  ];
  return (
    <form action={action} className="flex flex-wrap items-center gap-1">
      <input type="hidden" name="insightId" value={insightId} />
      {items
        .filter(([v]) => v !== status)
        .map(([v, label]) => (
          <Button
            key={v}
            type="submit"
            name="status"
            value={v}
            variant="ghost"
            size="sm"
            disabled={pending}
          >
            {label}
          </Button>
        ))}
      {state.error ? (
        <span role="alert" className="text-xs text-critical-text">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}

export function GenerateButton() {
  const [state, action, pending] = useActionState(generateInsightsAction, IDLE);
  return (
    <form action={action} className="space-y-1">
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Generating" : "Generate now"}
      </Button>
      {state.error ? (
        <p role="alert" className="max-w-xs text-xs text-critical-text">
          {state.error}
        </p>
      ) : null}
      {state.ok && state.message ? (
        <p role="status" className="max-w-xs text-xs text-muted">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}

export function IdeaForm({ idea }: { idea?: IdeaRow }) {
  const score = Array.from({ length: 10 }, (_, i) => ({
    value: String(i + 1),
    label: String(i + 1),
  }));
  return (
    <ActionForm action={saveIdeaAction}>
      {idea ? <input type="hidden" name="ideaId" value={idea.id} /> : null}
      <TextField
        name="title"
        label="Idea"
        defaultValue={idea?.title ?? ""}
        required
        maxLength={200}
      />
      <TextAreaField
        name="description"
        label="Details (optional)"
        defaultValue={idea?.description ?? ""}
        maxLength={2000}
      />
      <SelectField
        name="category"
        label="Category"
        options={[
          { value: "revenue", label: "Revenue" },
          { value: "cost", label: "Cost" },
          { value: "product", label: "Product" },
          { value: "marketing", label: "Marketing" },
          { value: "ops", label: "Operations" },
        ]}
        defaultValue={idea?.category ?? "revenue"}
      />
      <div className="grid grid-cols-3 gap-3">
        <SelectField
          name="impact"
          label="Impact"
          options={score}
          defaultValue={String(idea?.impact ?? 5)}
        />
        <SelectField
          name="confidence"
          label="Confidence"
          options={score}
          defaultValue={String(idea?.confidence ?? 5)}
        />
        <SelectField
          name="ease"
          label="Ease"
          options={score}
          defaultValue={String(idea?.ease ?? 5)}
        />
      </div>
      <p className="text-xs text-muted">
        Score is impact times confidence times ease, out of 1000.
      </p>
      {idea ? (
        <SelectField
          name="status"
          label="Status"
          options={IDEA_STATUS}
          defaultValue={idea.status}
        />
      ) : null}
      {idea ? (
        <TextAreaField
          name="result"
          label="Result note"
          defaultValue={idea.result ?? ""}
          hint="What happened when you tried it."
          maxLength={2000}
        />
      ) : null}
      <SubmitButton>{idea ? "Save idea" : "Add idea"}</SubmitButton>
    </ActionForm>
  );
}

export function IdeaStatusSelect({ ideaId, status }: { ideaId: string; status: string }) {
  const [state, action, pending] = useActionState(ideaStatusAction, IDLE);
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="ideaId" value={ideaId} />
      <select
        key={status}
        name="status"
        defaultValue={status}
        disabled={pending}
        aria-label="Idea status"
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="h-8 rounded-md border border-border-strong bg-surface px-1 text-xs"
      >
        {IDEA_STATUS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {state.error ? (
        <p role="alert" className="text-xs text-critical-text">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

export function ConvertButton({ ideaId }: { ideaId: string }) {
  const [state, action, pending] = useActionState(convertIdeaAction, IDLE);
  return (
    <form action={action}>
      <input type="hidden" name="ideaId" value={ideaId} />
      <Button type="submit" variant="ghost" size="sm" disabled={pending}>
        {pending ? "Converting" : "Convert to task"}
      </Button>
      {state.error ? (
        <span role="alert" className="ml-2 text-xs text-critical-text">
          {state.error}
        </span>
      ) : null}
    </form>
  );
}
