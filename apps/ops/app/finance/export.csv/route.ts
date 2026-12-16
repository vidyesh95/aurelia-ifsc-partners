import { requireMember, AuthError, authErrorResponse } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { toErrorResult } from "@/lib/errors";
import { exportMonthCsv, isMonthKey } from "@/lib/ledger-export";

const NO_STORE = { "cache-control": "private, no-store" } as const;

/**
 * Ledger export for ONE month, `?month=YYYY-MM` (partner only). The whole month is read before
 * the response is created, so a failure is a proper error status and never a truncated file.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    await requireMember("partner");
  } catch (error) {
    if (error instanceof AuthError) return authErrorResponse(error);
    throw error;
  }
  const month = new URL(request.url).searchParams.get("month");
  if (!isMonthKey(month)) {
    return Response.json(
      { error: "Choose a month: /finance/export.csv?month=2026-11" },
      { status: 400, headers: NO_STORE },
    );
  }
  try {
    const csv = await exportMonthCsv(getDb(), month);
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="ledger-${month}.csv"`,
        "x-content-type-options": "nosniff",
        ...NO_STORE,
      },
    });
  } catch (error) {
    const r = toErrorResult(error);
    return Response.json({ error: r.error }, { status: r.status, headers: NO_STORE });
  }
}
