/**
 * The row shape the browser sends back when committing an import slice. Kept free of server
 * imports so the client wizard can use it. The server re-validates every field and recomputes
 * `ref`, so nothing here is trusted.
 */
import type { PlanRow } from "./services/imports";

export function toWire(r: PlanRow) {
  return {
    line: r.line,
    date: r.date,
    description: r.description,
    amount: r.amount,
    ...(r.direction ? { direction: r.direction } : {}),
    ...(r.account ? { account: r.account } : {}),
    ...(r.memberId ? { memberId: r.memberId } : {}),
    ...(r.occurrence ? { occurrence: r.occurrence } : {}),
    ...(r.settlementId ? { settlementId: r.settlementId } : {}),
    ...(r.month ? { month: r.month } : {}),
    ...(r.video ? { video: r.video } : {}),
  };
}
