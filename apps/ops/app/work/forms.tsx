"use client";

import { useActionState, useRef } from "react";
import {
  ActionForm,
  SelectField,
  SubmitButton,
  TextAreaField,
  TextField,
  type Option,
} from "@/components/form";
import { IDLE } from "@/lib/action-state";
import { todayIST } from "@/lib/format";
import type { TaskView } from "@/lib/types";
import { changeTaskStatusAction, logWorkAction, saveTaskAction } from "./actions";

const IMPACT: Option[] = [
  { value: "revenue", label: "Revenue" },
  { value: "cost", label: "Cost" },
  { value: "growth", label: "Growth" },
  { value: "ops", label: "Operations" },
  { value: "compliance", label: "Compliance" },
];
const PRIORITY: Option[] = [
  { value: "1", label: "Urgent" },
  { value: "2", label: "High" },
  { value: "3", label: "Medium" },
  { value: "4", label: "Low" },
];
export const STATUS_OPTIONS: Option[] = [
  { value: "todo", label: "To do" },
  { value: "doing", label: "In progress" },
  { value: "blocked", label: "Blocked" },
  { value: "done", label: "Done" },
];

export function TaskForm({
  task,
  members,
  canAssignOthers,
  viewerId,
}: {
  task?: TaskView;
  members: Array<{ id: string; name: string }>;
  canAssignOthers: boolean;
  viewerId: string;
}) {
  const memberOptions = canAssignOthers ? members : members.filter((m) => m.id === viewerId);
  return (
    <ActionForm action={saveTaskAction}>
      {task ? <input type="hidden" name="taskId" value={task.id} /> : null}
      <TextField
        name="title"
        label="Title"
        defaultValue={task?.title ?? ""}
        required
        maxLength={200}
      />
      <TextAreaField
        name="description"
        label="Details (optional)"
        defaultValue={task?.description ?? ""}
        maxLength={2000}
      />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          name="assigneeId"
          label="Assignee"
          options={memberOptions.map((m) => ({ value: m.id, label: m.name }))}
          placeholder="Unassigned"
          defaultValue={task?.assigneeId ?? (canAssignOthers ? "" : viewerId)}
        />
        <SelectField
          name="status"
          label="Status"
          options={STATUS_OPTIONS}
          defaultValue={task?.status ?? "todo"}
        />
        <SelectField
          name="priority"
          label="Priority"
          options={PRIORITY}
          defaultValue={String(task?.priority ?? 3)}
        />
        <SelectField
          name="impact"
          label="Impact"
          options={IMPACT}
          defaultValue={task?.impact ?? "ops"}
        />
        <TextField name="dueOn" label="Due" type="date" defaultValue={task?.dueOn ?? ""} />
        <TextField
          name="estimate"
          label="Estimate"
          placeholder="2:30 or 2.5"
          defaultValue={task?.estimateMinutes ? formatHm(task.estimateMinutes) : ""}
        />
      </div>
      <TextField
        name="recurrence"
        label="Repeats (optional)"
        placeholder="daily, weekly:1, monthly:5"
        defaultValue={task?.recurrence ?? ""}
        hint="weekly:1 is every Monday; monthly:5 is the 5th of each month."
      />
      <SubmitButton>{task ? "Save task" : "Create task"}</SubmitButton>
    </ActionForm>
  );
}

function formatHm(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

export function LogHoursForm({ tasks }: { tasks: Array<{ id: string; title: string }> }) {
  return (
    <ActionForm action={logWorkAction}>
      <TextField name="date" label="Date" type="date" defaultValue={todayIST()} max={todayIST()} />
      <TextField
        name="duration"
        label="Time spent"
        placeholder="1:30 or 1.5"
        required
        hint="Hours and minutes (1:30) or decimal hours (1.5)."
        autoComplete="off"
      />
      <SelectField
        name="taskId"
        label="Task (optional)"
        options={tasks.map((t) => ({ value: t.id, label: t.title }))}
        placeholder="Not tied to a task"
      />
      <TextAreaField name="note" label="What did you work on" required maxLength={500} />
      <TextField
        name="deliverableUrl"
        label="Link to the result (optional)"
        type="url"
        placeholder="https://"
      />
      <SubmitButton>Log hours</SubmitButton>
    </ActionForm>
  );
}

/** Inline status select; submits as soon as the value changes. */
export function StatusSelect({
  taskId,
  status,
  disabled,
}: {
  taskId: string;
  status: string;
  disabled: boolean;
}) {
  const [state, action, pending] = useActionState(changeTaskStatusAction, IDLE);
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} action={action} className="space-y-1">
      <input type="hidden" name="taskId" value={taskId} />
      <select
        key={status}
        name="status"
        defaultValue={status}
        disabled={disabled || pending}
        aria-label="Change status"
        onChange={() => formRef.current?.requestSubmit()}
        className="h-8 rounded-md border border-border-strong bg-surface px-1 text-xs"
      >
        {STATUS_OPTIONS.map((o) => (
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
