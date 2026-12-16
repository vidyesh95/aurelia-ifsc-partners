import Link from "next/link";
import { NoAccess } from "@/components/no-access";
import { PageHeader } from "@/components/page-header";
import { Sheet } from "@/components/sheet";
import { StaticTable } from "@/components/static-table";
import { buttonVariants } from "@/components/ui/button";
import { getViewer } from "@/lib/auth";
import { currentFy, getBudgetGrid, getSettingsData } from "@/lib/data";
import { monthShort } from "@/lib/format";
import { viewerHas } from "@/lib/viewer-role";
import { BudgetGrid, BusinessForm, ProductForm } from "./forms";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  if (!(await viewerHas("partner"))) {
    return (
      <>
        <PageHeader title="Settings" />
        <NoAccess area="Settings" />
      </>
    );
  }
  const fy = currentFy();
  const [{ settings, products }, grid, viewer] = await Promise.all([
    getSettingsData(),
    getBudgetGrid(fy),
    getViewer(),
  ]);
  const values: Record<string, string> = {};
  for (const b of grid.budgets) values[`${b.month}|${b.accountCode}`] = String(b.amount / 100);
  const isOwner = viewer?.role === "owner";

  return (
    <>
      <PageHeader title="Settings" description="Business details, GST, products and budgets." />
      <div className="space-y-10">
        <section aria-labelledby="business">
          <h2 id="business" className="mb-3 text-base font-semibold">
            Business and GST
          </h2>
          <BusinessForm settings={settings} />
        </section>

        <section id="products" aria-labelledby="products-h">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="products-h" className="text-base font-semibold">
              Products
            </h2>
            <Sheet trigger="Add product" triggerVariant="primary" title="Add product">
              <ProductForm />
            </Sheet>
          </div>
          <StaticTable
            caption="Products"
            rows={products}
            rowKey={(p) => p.id}
            columns={[
              {
                header: "Name",
                value: (p) => (p.active ? p.name : `${p.name} (inactive)`),
                rowHeader: true,
              },
              { header: "Kind", value: (p) => p.kind, hideOnMobile: true },
              { header: "List price", value: (p) => p.pricePaise, kind: "money" },
              {
                header: "",
                render: (p) => (
                  <Sheet
                    trigger="Edit"
                    triggerVariant="ghost"
                    triggerSize="sm"
                    title={`Edit ${p.name}`}
                  >
                    <ProductForm product={p} />
                  </Sheet>
                ),
              },
            ]}
          />
        </section>

        <section id="budgets" aria-labelledby="budgets-h">
          <h2 id="budgets-h" className="mb-1 text-base font-semibold">
            Budgets for FY {fy}
          </h2>
          <p className="mb-3 text-sm text-muted">
            Planned spend per month in rupees. Leave a cell empty to keep it unchanged.
          </p>
          <BudgetGrid
            fy={fy}
            months={grid.months.map((m) => ({ key: m, label: monthShort(m) }))}
            accounts={grid.accounts}
            values={values}
          />
        </section>

        <section aria-labelledby="members-h">
          <h2 id="members-h" className="mb-1 text-base font-semibold">
            Members
          </h2>
          <p className="mb-3 max-w-prose text-sm text-muted">
            {isOwner
              ? "Add or edit members and set profit shares on the Team page."
              : "Only an owner can add members or change profit shares."}
          </p>
          {isOwner ? (
            <Link href="/team" className={buttonVariants({ variant: "secondary" })}>
              Manage team
            </Link>
          ) : null}
        </section>
      </div>
    </>
  );
}
