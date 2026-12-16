"use client";

/**
 * Form primitives wired to server actions. `ActionForm` runs `useActionState`, shows the error
 * summary, and exposes per-field errors to `Field` through context.
 */
import { LoaderCircle } from "lucide-react";
import {
  createContext,
  startTransition,
  useActionState,
  useContext,
  useEffect,
  useId,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { useSheetClose } from "@/components/sheet";
import { IDLE, type ActionState } from "@/lib/action-state";
import { cn } from "@/lib/utils";

type ServerAction = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const FormCtx = createContext<{ state: ActionState; pending: boolean }>({
  state: IDLE,
  pending: false,
});

export function useFormState(): { state: ActionState; pending: boolean } {
  return useContext(FormCtx);
}

interface ActionFormProps extends Omit<ComponentProps<"form">, "action" | "onSubmit"> {
  action: ServerAction;
  /** Close the surrounding sheet when the action succeeds. */
  closeOnSuccess?: boolean;
  /** Keep typed values (and file inputs) after submit; for multi-step forms. */
  keepValues?: boolean;
  onResult?: (state: ActionState) => void;
}

export function ActionForm({
  action,
  closeOnSuccess = true,
  keepValues = false,
  onResult,
  children,
  className,
  ...rest
}: ActionFormProps) {
  const [state, formAction, pending] = useActionState(action, IDLE);
  const close = useSheetClose();

  useEffect(() => {
    if (state.nonce === undefined) return;
    onResult?.(state);
    if (state.ok && closeOnSuccess) close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.nonce]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    if (!keepValues) return; // default: React submits and resets the form itself
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const data = new FormData(event.currentTarget, submitter);
    startTransition(() => formAction(data));
  }

  return (
    <FormCtx.Provider value={{ state, pending }}>
      <form
        {...rest}
        {...(keepValues ? {} : { action: formAction })}
        onSubmit={onSubmit}
        className={cn("space-y-4", className)}
      >
        {children}
        <FormStatus />
      </form>
    </FormCtx.Provider>
  );
}

function FormStatus() {
  const { state } = useFormState();
  if (state.error) {
    return (
      <p
        role="alert"
        className="rounded-md border border-critical/40 bg-critical-soft px-3 py-2 text-sm text-critical-text"
      >
        {state.error}
      </p>
    );
  }
  if (state.ok && state.message) {
    return (
      <p
        role="status"
        className="rounded-md border border-good/40 bg-good-soft px-3 py-2 text-sm text-good-text"
      >
        {state.message}
      </p>
    );
  }
  return null;
}

const controlClass =
  "h-9 w-full rounded-md border border-border-strong bg-surface px-3 text-sm text-fg placeholder:text-subtle focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent disabled:opacity-50";

interface FieldProps {
  name: string;
  label: string;
  hint?: string;
  children: (props: {
    id: string;
    name: string;
    "aria-describedby": string | undefined;
    "aria-invalid": boolean;
  }) => ReactNode;
  className?: string;
}

/** Label + control + hint + error. The control is a render prop so any element can be used. */
export function Field({ name, label, hint, children, className }: FieldProps) {
  const id = useId();
  const { state } = useFormState();
  const errors = state.fieldErrors?.[name];
  const describedBy =
    [hint ? `${id}-hint` : null, errors ? `${id}-err` : null].filter(Boolean).join(" ") ||
    undefined;
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={id} className="block text-sm font-medium text-fg">
        {label}
      </label>
      {children({ id, name, "aria-describedby": describedBy, "aria-invalid": Boolean(errors) })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {errors ? (
        <p id={`${id}-err`} className="text-xs text-critical-text">
          {errors[0]}
        </p>
      ) : null}
    </div>
  );
}

type InputProps = Omit<ComponentProps<"input">, "name"> & {
  name: string;
  label: string;
  hint?: string;
};

export function TextField({ name, label, hint, className, ...rest }: InputProps) {
  return (
    <Field
      name={name}
      label={label}
      {...(hint ? { hint } : {})}
      {...(className ? { className } : {})}
    >
      {(p) => (
        <input
          {...p}
          {...rest}
          className={cn(controlClass, rest.type === "file" && "h-auto py-1.5")}
        />
      )}
    </Field>
  );
}

export function TextAreaField({
  name,
  label,
  hint,
  className,
  ...rest
}: Omit<ComponentProps<"textarea">, "name"> & { name: string; label: string; hint?: string }) {
  return (
    <Field
      name={name}
      label={label}
      {...(hint ? { hint } : {})}
      {...(className ? { className } : {})}
    >
      {(p) => <textarea {...p} rows={3} {...rest} className={cn(controlClass, "h-auto py-2")} />}
    </Field>
  );
}

export interface Option {
  value: string;
  label: string;
}

export function SelectField({
  name,
  label,
  hint,
  options,
  placeholder,
  className,
  ...rest
}: Omit<ComponentProps<"select">, "name"> & {
  name: string;
  label: string;
  hint?: string;
  options: readonly Option[];
  /** Adds an empty first option with this text. */
  placeholder?: string;
}) {
  return (
    <Field
      name={name}
      label={label}
      {...(hint ? { hint } : {})}
      {...(className ? { className } : {})}
    >
      {(p) => (
        <select {...p} {...rest} className={controlClass}>
          {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function CheckboxField({
  name,
  label,
  hint,
  ...rest
}: Omit<ComponentProps<"input">, "name" | "type"> & {
  name: string;
  label: string;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <input
        id={id}
        name={name}
        type="checkbox"
        {...rest}
        className="mt-0.5 size-4 rounded border-border-strong accent-[var(--accent)]"
      />
      <label htmlFor={id} className="text-sm text-fg">
        {label}
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </label>
    </div>
  );
}

export function SubmitButton({
  children,
  pendingLabel = "Saving",
  variant = "primary",
  name,
  value,
  className,
}: {
  children: ReactNode;
  pendingLabel?: string;
  variant?: "primary" | "secondary" | "ghost";
  name?: string;
  value?: string;
  className?: string;
}) {
  const { pending } = useFormState();
  return (
    <Button
      type="submit"
      variant={variant}
      disabled={pending}
      {...(name ? { name } : {})}
      {...(value ? { value } : {})}
      {...(className ? { className } : {})}
    >
      {pending ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : null}
      {pending ? pendingLabel : children}
    </Button>
  );
}
