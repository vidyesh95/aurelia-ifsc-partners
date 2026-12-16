/**
 * Real, publishable seed: the India default chart of accounts and default settings.
 * Idempotent: safe to run on every deploy (`INSERT OR IGNORE`).
 */
import { INDIA_DEFAULT_ACCOUNTS } from "@aurelia/core";
import { insertSql, sqlJson } from "./sql.ts";

export const DEFAULT_SETTINGS_JSON = {
  gst_registered: false,
  gstin: null,
  home_state_code: null,
  gst_filing: "monthly",
  business_name: "",
} as const;

export function accountsSeedSql(): string {
  const lines: string[] = ["-- Aurelia: India chart of accounts + default settings (idempotent)"];
  for (const a of INDIA_DEFAULT_ACCOUNTS) {
    lines.push(
      insertSql(
        "accounts",
        {
          id: `acc_${a.code}`,
          code: a.code,
          name: a.name,
          type: a.type,
          group_name: a.group,
          is_cash: a.isCash ?? false,
          gst_role: a.gstRole ?? null,
          per_member: a.perMember ?? false,
          active: true,
        },
        { orIgnore: true },
      ),
    );
  }
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS_JSON)) {
    lines.push(`INSERT OR IGNORE INTO settings (key, value) VALUES ('${key}', ${sqlJson(value)});`);
  }
  return lines.join("\n") + "\n";
}
