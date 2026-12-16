/** Shape returned by every form server action (used with `useActionState`). */
export interface ActionState {
  ok: boolean;
  error?: string;
  fieldErrors?: Record<string, string[]>;
  /** Short success note ("Saved"). */
  message?: string;
  /** Optional payload for multi-step forms (import preview). JSON-serializable only. */
  data?: unknown;
  /** Changes on every submission so the UI can react to repeated identical results. */
  nonce?: number;
}

export const IDLE: ActionState = { ok: false };
