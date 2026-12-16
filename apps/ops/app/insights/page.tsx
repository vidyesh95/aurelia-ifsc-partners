import { Lightbulb } from "lucide-react";
import { AiBadge } from "@/components/ai-badge";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SeverityBadge } from "@/components/severity-badge";
import { Sheet } from "@/components/sheet";
import { getViewer } from "@/lib/auth";
import { hasRole } from "@/lib/auth-core";
import { getInsightsPage } from "@/lib/data";
import { formatDate, formatINR } from "@/lib/format";
import { ConvertButton, GenerateButton, IdeaForm, IdeaStatusSelect, TriageButtons } from "./forms";

export const metadata = { title: "Insights" };

const METRIC_LABEL = (k: string) => k.replace(/([A-Z])/g, " $1").toLowerCase();

export default async function InsightsPage() {
  const [{ insights, ideas }, viewer] = await Promise.all([getInsightsPage(), getViewer()]);
  const canWrite = viewer ? hasRole(viewer.role, "member") : false;
  const canGenerate = viewer ? hasRole(viewer.role, "partner") : false;

  return (
    <>
      <PageHeader
        title="Insights"
        description="What the numbers are telling you, and the ideas worth testing."
        actions={canGenerate ? <GenerateButton /> : null}
      />

      <section aria-label="Open insights" className="mb-10">
        <h2 className="mb-3 text-base font-semibold">Open insights</h2>
        {insights.length === 0 ? (
          <EmptyState
            icon={Lightbulb}
            title="Nothing needs attention"
            description="New insights appear here as the numbers move. Partners can also generate them now."
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {insights.map((i) => (
              <li key={i.id} className="space-y-2 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={i.severity} />
                  {i.source === "ai" ? <AiBadge /> : null}
                  <span className="text-xs text-muted">
                    {formatDate(i.createdAt.slice(0, 10))}
                    {i.status === "acked" ? " - acknowledged" : ""}
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-fg">{i.title}</h3>
                <p className="max-w-prose text-sm text-muted">{i.body}</p>
                {i.metrics && Object.keys(i.metrics).length > 0 ? (
                  <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
                    {Object.entries(i.metrics)
                      .slice(0, 6)
                      .map(([k, v]) => (
                        <div key={k} className="flex gap-1.5">
                          <dt className="text-muted">{METRIC_LABEL(k)}</dt>
                          <dd className="figure text-fg">{v ?? "-"}</dd>
                        </div>
                      ))}
                  </dl>
                ) : null}
                {canWrite ? <TriageButtons insightId={i.id} status={i.status} /> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Ideas backlog">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Ideas, best first</h2>
          {canWrite ? (
            <Sheet trigger="Add idea" triggerVariant="primary" title="Add idea">
              <IdeaForm />
            </Sheet>
          ) : null}
        </div>
        {ideas.length === 0 ? (
          <EmptyState
            icon={Lightbulb}
            title="No ideas yet"
            description="Add something worth testing. Score it by impact, confidence and ease."
          />
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border bg-surface">
            {ideas.map((idea) => (
              <li
                key={idea.id}
                className="grid gap-3 p-4 sm:grid-cols-[4rem_minmax(0,1fr)_auto] sm:items-start"
              >
                <div>
                  <div className="figure text-xl font-semibold">{idea.score ?? "-"}</div>
                  <div className="text-xs text-muted">score</div>
                </div>
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold text-fg">{idea.title}</h3>
                    {idea.source === "ai" ? <AiBadge /> : null}
                  </div>
                  {idea.description ? (
                    <p className="max-w-prose text-sm text-muted">{idea.description}</p>
                  ) : null}
                  <p className="text-xs text-muted">
                    {idea.category} - impact {idea.impact}, confidence {idea.confidence}, ease{" "}
                    {idea.ease}
                    {idea.expectedValuePaise
                      ? ` - expected ${formatINR(idea.expectedValuePaise)} a month`
                      : ""}
                  </p>
                  {idea.result ? <p className="text-sm text-fg">Result: {idea.result}</p> : null}
                </div>
                {canWrite ? (
                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <IdeaStatusSelect ideaId={idea.id} status={idea.status} />
                    {!idea.taskId ? (
                      <ConvertButton ideaId={idea.id} />
                    ) : (
                      <span className="text-xs text-muted">Has a task</span>
                    )}
                    <Sheet trigger="Edit" triggerVariant="ghost" triggerSize="sm" title="Edit idea">
                      <IdeaForm idea={idea} />
                    </Sheet>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
