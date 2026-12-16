import Link from "next/link";
import { NoAccess } from "@/components/no-access";
import { PageHeader } from "@/components/page-header";
import { getFinanceLookups } from "@/lib/data";
import { viewerHas } from "@/lib/viewer-role";
import { ImportWizard } from "./import-wizard";

export const metadata = { title: "Import" };

export default async function ImportPage() {
  if (!(await viewerHas("partner"))) {
    return (
      <>
        <PageHeader title="Import" />
        <NoAccess area="Imports" />
      </>
    );
  }
  const { accounts, members } = await getFinanceLookups();
  return (
    <>
      <PageHeader
        title="Import"
        description="Upload a CSV, check the preview, then confirm. Rows already imported are flagged and never posted twice."
        actions={
          <Link
            href="/finance"
            className="text-sm font-medium text-accent-text underline-offset-2 hover:underline"
          >
            Back to finance
          </Link>
        }
      />
      <ImportWizard accounts={accounts} members={members} />
    </>
  );
}
