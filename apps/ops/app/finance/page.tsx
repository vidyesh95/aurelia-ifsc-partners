import { ChartColumn, Landmark } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { LazyTrendChart } from "@/components/lazy-charts";
import { NoAccess } from "@/components/no-access";
import { PageHeader } from "@/components/page-header";
import { Sheet } from "@/components/sheet";
import { StaticTable } from "@/components/static-table";
import { Tabs } from "@/components/tabs";
import { buttonVariants } from "@/components/ui/button";
import {
  getBudgetReport,
  getFinanceLookups,
  getGstReport,
  getLedgerPage,
  getMemberBalances,
  getPnlReport,
  type LedgerFilters,
} from "@/lib/data";
import { firstParam, fyMonths, monthLong, monthShort, resolveFy } from "@/lib/format";
import { receiptsEnabled } from "@/lib/receipts";
import { viewerHas } from "@/lib/viewer-role";
import { cn } from "@/lib/utils";
import { ExpenseForm, IncomeForm, MemberMoneyForm, type Lookups } from "./entry-forms";
import { ReverseButton } from "./reverse-button";
import { Money } from "@/components/money";
import type { TrendPoint } from "@/lib/types";
import { formatDay } from "@/lib/format";
import type { EntryView } from "@aurelia/db";

export const metadata = { title: "Finance" };

type SearchParams = Record<string, string | string[] | undefined>;
const TABS = ["ledger", "pnl", "gst", "budget", "members"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  ledger: "Ledger",
  pnl: "Profit and loss",
  gst: "GST",
  budget: "Budget vs actual",
  members: "Member balances",
};

const SOURCES = ["manual", "razorpay", "import", "youtube", "system"] as const;

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  if (!(await viewerHas("partner"))) {
    return (
      <>
        <PageHeader title="Finance" />
        <NoAccess area="Finance" />
      </>
    );
  }
  const sp = await searchParams;
  const fy = resolveFy(sp.fy);
  const tabParam = firstParam(sp.tab);
  const tab: Tab = (TABS as readonly string[]).includes(tabParam ?? "")
    ? (tabParam as Tab)
    : "ledger";
  const lookups = await getFinanceLookups();
  const formLookups: Lookups = {
    accounts: lookups.accounts,
    members: lookups.members,
    products: lookups.products,
    gstRegistered: lookups.settings.gstRegistered,
    receiptsEnabled: receiptsEnabled(),
  };

  return (
    <>
      <PageHeader
        title="Finance"
        description={`FY ${fy}. Ledger, profit and loss, GST and member balances.`}
        actions={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Sheet
              trigger="Add income"
              title="Add income"
              description="Money earned by the business."
            >
              <IncomeForm lookups={formLookups} />
            </Sheet>
            <Sheet
              trigger="Add expense"
              triggerVariant="primary"
              title="Add expense"
              description="Money spent, by the business or out of pocket."
            >
              <ExpenseForm lookups={formLookups} />
            </Sheet>
            <Sheet
              trigger="Capital in"
              title="Record capital in"
              description="Money a founder put into the business."
            >
              <MemberMoneyForm lookups={formLookups} mode="capital" />
            </Sheet>
            <Sheet
              trigger="Record drawing"
              title="Record a partner drawing"
              description="Money a partner takes out of the business."
            >
              <MemberMoneyForm lookups={formLookups} mode="drawing" />
            </Sheet>
            <Sheet
              trigger="Reimburse"
              title="Reimburse a member"
              description="Pay back out-of-pocket spend."
            >
              <MemberMoneyForm lookups={formLookups} mode="reimburse" />
            </Sheet>
            <Link href="/finance/import" className={buttonVariants({ variant: "secondary" })}>
              Import
            </Link>
            <details className="relative">
              <summary
                className={cn(
                  buttonVariants({ variant: "secondary" }),
                  "cursor-pointer list-none [&::-webkit-details-marker]:hidden",
                )}
              >
                Export CSV
              </summary>
              <div className="absolute right-0 z-10 mt-1 w-44 rounded-md border border-border bg-surface p-1 shadow-lg">
                <p className="px-2 py-1 text-xs text-muted">One file per month, FY {fy}</p>
                <ul>
                  {fyMonths(fy).map((m) => (
                    <li key={m}>
                      <a
                        href={`/finance/export.csv?month=${m}`}
                        className="block rounded px-2 py-1 text-sm text-fg hover:bg-raised"
                      >
                        {monthLong(m)}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          </div>
        }
      />
      <Tabs
        active={tab}
        items={TABS.map((t) => ({
          id: t,
          label: TAB_LABEL[t],
          href: `/finance?tab=${t}&fy=${fy}`,
        }))}
      />
      {tab === "ledger" ? <LedgerTab fy={fy} sp={sp} lookups={lookups} /> : null}
      {tab === "pnl" ? <PnlTab fy={fy} /> : null}
      {tab === "gst" ? <GstTab fy={fy} registered={lookups.settings.gstRegistered} /> : null}
      {tab === "budget" ? <BudgetTab fy={fy} accounts={lookups.accounts} /> : null}
      {tab === "members" ? <MembersTab /> : null}
    </>
  );
}

// -- ledger -----------------------------------------------------------------------------------

function entryTotal(e: EntryView): number {
  return e.lines.reduce((sum, l) => sum + l.debit, 0);
}

async function LedgerTab({
  fy,
  sp,
  lookups,
}: {
  fy: string;
  sp: SearchParams;
  lookups: Awaited<ReturnType<typeof getFinanceLookups>>;
}) {
  const source = firstParam(sp.source);
  const filters: LedgerFilters = {
    fy,
    month: firstParam(sp.month),
    account: firstParam(sp.account),
    member: firstParam(sp.member),
    product: firstParam(sp.product),
    source: (SOURCES as readonly string[]).includes(source ?? "")
      ? (source as EntryView["source"])
      : undefined,
    search: firstParam(sp.q),
    cursor: firstParam(sp.cursor),
  };
  const page = await getLedgerPage(filters);
  const select = "h-9 rounded-md border border-border-strong bg-surface px-2 text-sm text-fg";
  const carry = new URLSearchParams();
  for (const [k, v] of Object.entries({
    tab: "ledger",
    fy,
    month: filters.month,
    account: filters.account,
    member: filters.member,
    product: filters.product,
    source: filters.source,
    q: filters.search,
  })) {
    if (v) carry.set(k, v);
  }
  const reversedIds = new Set(
    page.entries.flatMap((e) => (e.reversesEntryId ? [e.reversesEntryId] : [])),
  );

  return (
    <div className="space-y-4">
      <form method="get" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="ledger" />
        <input type="hidden" name="fy" value={fy} />
        <label className="text-xs text-muted">
          Month
          <select
            name="month"
            defaultValue={filters.month ?? ""}
            className={cn(select, "mt-1 block")}
          >
            <option value="">Whole year</option>
            {fyMonths(fy).map((m) => (
              <option key={m} value={m}>
                {monthLong(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted">
          Account
          <select
            name="account"
            defaultValue={filters.account ?? ""}
            className={cn(select, "mt-1 block")}
          >
            <option value="">All</option>
            {lookups.accounts.map((a) => (
              <option key={a.code} value={a.code}>
                {a.code} {a.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted">
          Member
          <select
            name="member"
            defaultValue={filters.member ?? ""}
            className={cn(select, "mt-1 block")}
          >
            <option value="">All</option>
            {lookups.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted">
          Product
          <select
            name="product"
            defaultValue={filters.product ?? ""}
            className={cn(select, "mt-1 block")}
          >
            <option value="">All</option>
            {lookups.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted">
          Source
          <select
            name="source"
            defaultValue={filters.source ?? ""}
            className={cn(select, "mt-1 block")}
          >
            <option value="">All</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-muted">
          Search
          <input
            name="q"
            defaultValue={filters.search ?? ""}
            placeholder="Memo or reference"
            className={cn(select, "mt-1 block w-44")}
          />
        </label>
        <button type="submit" className={buttonVariants({ variant: "secondary" })}>
          Filter
        </button>
        <Link
          href={`/finance?tab=ledger&fy=${fy}`}
          className={buttonVariants({ variant: "ghost" })}
        >
          Clear
        </Link>
      </form>

      {page.entries.length === 0 ? (
        <EmptyState
          icon={Landmark}
          title="No entries match"
          description="Record income, an expense or capital in with the buttons above, or import a bank statement."
        />
      ) : (
        <StaticTable
          caption="Journal entries, newest first"
          rows={page.entries}
          rowKey={(e) => e.id}
          columns={[
            { header: "Date", value: (e) => formatDay(e.date), nowrap: true },
            {
              header: "Description",
              rowHeader: true,
              render: (e) => (
                <div className="min-w-48">
                  <div>{e.memo}</div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                    <span>{e.source}</span>
                    {e.reversesEntryId ? <span>Reversal</span> : null}
                    {reversedIds.has(e.id) ? <span>Reversed</span> : null}
                    {e.receiptKey ? (
                      <a
                        className="text-accent-text underline-offset-2 hover:underline"
                        href={`/finance/${e.receiptKey}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Receipt
                      </a>
                    ) : null}
                  </div>
                </div>
              ),
            },
            {
              header: "Lines",
              hideOnMobile: true,
              render: (e) => (
                <ul className="space-y-0.5 text-xs text-muted">
                  {e.lines.map((l) => (
                    <li key={l.id} className="whitespace-nowrap">
                      {l.debit > 0 ? "Dr" : "Cr"} {l.accountCode} {l.accountName}{" "}
                      <Money paise={l.debit > 0 ? l.debit : l.credit} />
                    </li>
                  ))}
                </ul>
              ),
            },
            { header: "Amount", render: (e) => <Money paise={entryTotal(e)} />, align: "right" },
            {
              header: "",
              render: (e) =>
                e.reversesEntryId || reversedIds.has(e.id) ? null : (
                  <ReverseButton entryId={e.id} />
                ),
            },
          ]}
        />
      )}
      <div className="flex items-center justify-between text-sm">
        <span className="text-muted">Showing up to 50 entries per page, newest first.</span>
        <div className="flex gap-2">
          {filters.cursor ? (
            <Link
              href={`/finance?${carry.toString()}`}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Back to newest
            </Link>
          ) : null}
          {page.nextCursor ? (
            <Link
              href={`/finance?${carry.toString()}&cursor=${encodeURIComponent(page.nextCursor)}`}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
            >
              Older entries
            </Link>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// -- profit and loss --------------------------------------------------------------------------

async function PnlTab({ fy }: { fy: string }) {
  const [pnl, lookups] = await Promise.all([getPnlReport(fy), getFinanceLookups()]);
  const productName = new Map(lookups.products.map((p) => [p.id, p.name]));
  const trend: TrendPoint[] = pnl.months.map((m) => ({
    month: m.month,
    revenue: m.income,
    expenses: m.expenses,
    net: m.net,
  }));
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          ["Income", pnl.totals.income],
          ["Expenses", pnl.totals.expenses],
          ["Net", pnl.totals.net],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-lg border border-border bg-surface p-4">
            <div className="eyebrow">{label}</div>
            <div className="figure mt-1 text-2xl font-semibold">
              <Money paise={Number(value)} />
            </div>
          </div>
        ))}
      </div>
      <LazyTrendChart data={trend} fy={fy} />
      <section>
        <h2 className="mb-2 text-base font-semibold">By month</h2>
        <StaticTable
          caption="Monthly profit and loss"
          rows={pnl.months}
          rowKey={(m) => m.month}
          columns={[
            {
              header: "Month",
              value: (m) => `${monthShort(m.month)} ${m.month.slice(0, 4)}`,
              rowHeader: true,
            },
            { header: "Income", value: (m) => m.income, kind: "money" },
            { header: "Expenses", value: (m) => m.expenses, kind: "money" },
            { header: "Net", value: (m) => m.net, kind: "money" },
          ]}
        />
      </section>
      <section>
        <h2 className="mb-2 text-base font-semibold">By account</h2>
        <StaticTable
          caption="Profit and loss by account"
          rows={pnl.byAccount}
          rowKey={(a) => a.code}
          columns={[
            { header: "Account", value: (a) => `${a.code} ${a.name}`, rowHeader: true },
            { header: "Type", value: (a) => a.type, hideOnMobile: true },
            { header: "Amount", value: (a) => a.amount, kind: "money" },
          ]}
        />
      </section>
      <section>
        <h2 className="mb-2 text-base font-semibold">By product</h2>
        <StaticTable
          caption="Profit and loss by product"
          rows={pnl.byProduct}
          rowKey={(p) => p.productId ?? "none"}
          columns={[
            {
              header: "Product",
              value: (p) =>
                p.productId
                  ? (productName.get(p.productId) ?? "Removed product")
                  : "Not tied to a product",
              rowHeader: true,
            },
            { header: "Income", value: (p) => p.income, kind: "money" },
            { header: "Expenses", value: (p) => p.expenses, kind: "money" },
            { header: "Net", value: (p) => p.net, kind: "money" },
            { header: "Margin", value: (p) => p.marginBp, kind: "bp" },
          ]}
        />
      </section>
    </div>
  );
}

// -- GST --------------------------------------------------------------------------------------

async function GstTab({ fy, registered }: { fy: string; registered: boolean }) {
  if (!registered) {
    return (
      <EmptyState
        icon={ChartColumn}
        title="GST is not switched on"
        description="Turn on GST registered in Settings to book GST on new entries and see output and input tax here."
        action={{ href: "/settings", label: "Open settings" }}
      />
    );
  }
  const gst = await getGstReport(fy);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Head-wise net per month. It does not apply the statutory order of setting off credits, so
        confirm with your CA before filing.
      </p>
      <StaticTable
        caption="GST by month"
        rows={[
          ...gst.months.map((m) => ({ label: monthLong(m.month), s: m.summary, key: m.month })),
          { label: `FY ${fy}`, s: gst.total, key: "total" },
        ]}
        rowKey={(r) => r.key}
        columns={[
          { header: "Period", value: (r) => r.label, rowHeader: true },
          { header: "Output tax", value: (r) => r.s.outputTax, kind: "money" },
          { header: "Input credit", value: (r) => r.s.inputTax, kind: "money" },
          { header: "Net payable", value: (r) => r.s.netPayable, kind: "money" },
        ]}
      />
    </div>
  );
}

// -- budget -----------------------------------------------------------------------------------

async function BudgetTab({
  fy,
  accounts,
}: {
  fy: string;
  accounts: Array<{ code: string; name: string }>;
}) {
  const rows = await getBudgetReport(fy);
  const names = new Map(accounts.map((a) => [a.code, a.name]));
  const withBudget = rows.filter((r) => r.budget > 0 || r.actual > 0);
  return withBudget.length === 0 ? (
    <EmptyState
      icon={ChartColumn}
      title="No budgets yet"
      description="Set monthly budgets per expense account in Settings to compare plan with actuals here."
      action={{ href: "/settings#budgets", label: "Set budgets" }}
    />
  ) : (
    <StaticTable
      caption="Budget versus actual"
      rows={withBudget}
      rowKey={(r) => `${r.month}-${r.accountCode}`}
      columns={[
        { header: "Month", value: (r) => monthLong(r.month), nowrap: true },
        {
          header: "Account",
          value: (r) => `${r.accountCode} ${names.get(r.accountCode) ?? ""}`,
          rowHeader: true,
        },
        { header: "Budget", value: (r) => r.budget, kind: "money" },
        { header: "Actual", value: (r) => r.actual, kind: "money" },
        { header: "Variance", value: (r) => r.variance, kind: "money" },
        { header: "Used", value: (r) => r.usedBp, kind: "bp" },
      ]}
    />
  );
}

// -- member balances --------------------------------------------------------------------------

async function MembersTab() {
  const balances = await getMemberBalances();
  return (
    <StaticTable
      caption="Member balances"
      rows={balances}
      rowKey={(b) => b.memberId}
      columns={[
        { header: "Member", value: (b) => b.name, rowHeader: true },
        { header: "Capital in", value: (b) => b.capital, kind: "money" },
        { header: "Drawings", value: (b) => b.drawings, kind: "money" },
        { header: "Reimbursable", value: (b) => b.reimbursable, kind: "money" },
      ]}
    />
  );
}
