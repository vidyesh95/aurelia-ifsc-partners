import { monotonicFactory } from "ulidx";

const factory = monotonicFactory();

/** New ULID. Monotonic within a process, so ids created in order also sort in order. */
export function newId(): string {
  return factory();
}

/** Current UTC timestamp in the same format as the `created_at` column default. */
export function nowIso(): string {
  return new Date().toISOString();
}
