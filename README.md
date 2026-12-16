# Aurelia IFSC Partners: Ops Hub

An **internal founders' Ops Hub**: finance (double-entry ledger, P&L, GST), work and contribution tracking, and an insights and ideas board with a weekly AI digest. The **code is public** for transparency; the **data is private** and lives only in Cloudflare D1 behind Cloudflare Access (see [ADR 0002](docs/adr/0002-public-code-private-data.md)).

**Never commit real business data.** No real figures, exports, bank or Razorpay files, database files, `.env` or `.dev.vars`. The demo seed is fictional.

It runs entirely on the **Cloudflare Workers free plan** (10 ms CPU per request or cron, at most 50 D1 queries per invocation). No paid services are required.

## Architecture

```
  Founders (browser)                      CLI / Claude Code (/insights)
        |                                        |  JSON over HTTPS
        |  Cloudflare Access login               |  Access service token
        v                                        v
  +------------------------------------------------------+
  |  apps/ops  (aurelia-ops, vinext dashboard + /api/*)  |
  |  pages, server actions, JSON API for the CLI         |
  +--------+---------------------------+-----------------+
           | Drizzle                   | service binding (RPC: JobsRpc)
           v                           v
  +----------------+        +--------------------------------------------+
  |  D1 (SQLite)   |<-------|  apps/jobs  (aurelia-jobs)                  |
  |  ledger, work, | Drizzle|  POST /webhooks/razorpay  (HMAC verified)   |
  |  insights, ... |        |  crons: daily rules + KPI snapshots,        |
  +----------------+        |         weekly AI digest, weekly B2 backup  |
        ^                   +-----+----------------+---------------------+
        |                         |                |
  B2: receipts (ops)       Workers AI / Gemini   B2: backups (jobs)
                            via AI Gateway
  Razorpay --webhook--> apps/jobs

  packages/core  pure domain logic: money, GST, ledger, reports, KPIs, rules
  packages/db    Drizzle schema, migrations, queries, node:sqlite D1 shim (@aurelia/db/testing)
  packages/cli   `pnpm ops ...`
```

| Path            | What it is                                                                       |
| --------------- | -------------------------------------------------------------------------------- |
| `apps/ops`      | Dashboard (vinext) plus the JSON API the CLI uses; fully behind Access           |
| `apps/jobs`     | Razorpay webhook, crons, and the `JobsRpc` entrypoint used by "Generate now"     |
| `apps/academy`  | Phase 2 public course site (planning notes only)                                 |
| `packages/core` | Money in integer paise, GST, ledger, reports, KPIs, insight rules, contributions |
| `packages/db`   | Drizzle schema, migrations, query helpers, demo seed, test D1 shim               |
| `packages/cli`  | The `ops` command line tool                                                      |

## Quickstart

Requires Node 22.18 or newer and pnpm 12.

```sh
pnpm install
pnpm db:setup:local        # migrations + chart of accounts into .local-state/
pnpm db:seed:demo:local    # fictional demo data (safe to re-run)
pnpm dev                   # ops and jobs in parallel
```

| URL                                              | What                                                     |
| ------------------------------------------------ | -------------------------------------------------------- |
| http://localhost:5173                            | Ops dashboard (local dev signs you in as the demo owner) |
| http://localhost:8788                            | Jobs Worker (only `POST /webhooks/razorpay` is served)   |
| http://localhost:5173/cdn-cgi/local/explorer/api | Local explorer (D1, R2, Workers) for the ops Worker      |

Local state is shared by both apps in `.local-state/` (gitignored), including simulated R2 buckets for receipts and backups (production uses Backblaze B2, see the setup playbook). The local Workers have no AI binding, so "Generate now" on `/insights` reaches the jobs Worker over RPC and answers "Added 0 insights and 0 ideas".

Run the scheduled jobs locally by posting the cron expression to the jobs dev server:

```sh
curl -X POST "http://localhost:8788/cdn-cgi/local/explorer/api/local/scheduled?worker=aurelia-jobs" \
  -H 'content-type: application/json' -d '{"cron":"30 20 * * *"}'
```

The cron strings are listed in `apps/jobs/cloudflare.config.ts`: `30 20 * * *` (daily, 02:00 IST), `30 21 * * SUN` (weekly AI digest, Monday 03:00 IST) and `* 21-23 * * SUN` (weekly backup ticks, every minute for 3 hours: Monday 02:30-05:29 IST).

## Commands

| Command                                     | Purpose                                                                                        |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm install`                              | Install all workspace dependencies                                                             |
| `pnpm dev`                                  | Run `apps/ops` (5173) and `apps/jobs` (8788) in parallel                                       |
| `pnpm check`                                | Format and lint everything (Vite+, oxfmt and oxlint)                                           |
| `pnpm check:fix`                            | Same, applying fixes                                                                           |
| `pnpm typecheck`                            | `tsc --noEmit` in every package (apps also regenerate `cf` types)                              |
| `pnpm test`                                 | Vitest across the workspace (`vp test`)                                                        |
| `pnpm run ci`                               | `check`, `typecheck` and `test`, as CI runs them                                               |
| `pnpm ops ...`                              | The CLI (see below)                                                                            |
| `pnpm db:generate`                          | Generate a Drizzle migration after a schema change                                             |
| `pnpm db:migrate:local`                     | Apply migrations to the local D1                                                               |
| `pnpm db:seed:accounts:local`               | Seed the chart of accounts and settings locally                                                |
| `pnpm db:seed:demo:local`                   | Load the fictional demo data locally                                                           |
| `pnpm db:setup:local`                       | `db:migrate:local` then `db:seed:accounts:local`                                               |
| `pnpm db:migrate:remote`                    | Apply migrations to the real D1 (after [Cloudflare setup](docs/playbooks/cloudflare-setup.md)) |
| `pnpm --filter @aurelia/ops build`          | Production build of the dashboard                                                              |
| `pnpm --filter @aurelia/jobs build`         | Production build of the jobs Worker                                                            |
| `pnpm --filter @aurelia/jobs restore <dir>` | Turn a downloaded B2 backup folder into SQL (see [restore](docs/playbooks/restore.md))         |

## CLI

`pnpm ops` talks to the ops API. Point it at a server with `OPS_BASE_URL` (or `--base-url`); in production also set `CF_ACCESS_CLIENT_ID` and `CF_ACCESS_CLIENT_SECRET` (an Access service token) in `.env` (copy `.env.example`; it is gitignored). The default is `http://localhost:5173`. Every command takes `--json`, `--verbose` and `--base-url`. Exit codes: 0 ok, 1 invalid input or API error, 2 config, auth or connectivity.

```sh
pnpm ops whoami
pnpm ops report pnl --fy 2026-27 --json
pnpm ops report kpis
pnpm ops report digest

# The amount includes GST unless you add --excl. Repeating a --ref is a no-op.
pnpm ops add expense --amount 11800 --gst 18 --category software --memo "Figma" --ref inv-2041
pnpm ops add income --amount 4999 --gst 18 --category subscriptions --memo "Cohort seat" --product <id>
pnpm ops add capital --member asha@example.com --amount 50000 --memo "Seed money" --ref bank-123
pnpm ops add drawing --member asha@example.com --amount 10000 --memo "Owner draw"
pnpm ops log-work --hours 1.5 --task <id> --note "Edited lesson 4"
pnpm ops add idea --title "Yearly plan" --description "Two months free" --category revenue \
  --impact 7 --confidence 6 --ease 8 --expected-monthly 15000
pnpm ops add insight --title "Cloud costs up" --body "Check Workers usage" --severity warn
pnpm ops tasks [--all] [--everyone]
pnpm ops import razorpay settlements.csv [--yes]    # previews with a dry run first
```

Writing entries, ideas, insights and imports needs the **partner** role; work logs and tasks need **member**. Playbooks: [record an expense](docs/playbooks/record-expense.md), [record income](docs/playbooks/record-income.md), [log work](docs/playbooks/log-work.md).

## `/insights` in Claude Code

The project skill [`.claude/skills/insights/SKILL.md`](.claude/skills/insights/SKILL.md) turns Claude Code into a growth advisor. Type `/insights` in Claude Code from the repo root: it reads `pnpm ops report digest|kpis|pnl --json` (aggregates only, no personal data), proposes up to five scored ideas under SEBI and zero-recurring-cost constraints, asks you which to keep, then saves them with `pnpm ops add idea --source ai` and `pnpm ops add insight`. Triage the results in `/insights` on the dashboard and review them on Mondays ([weekly review](docs/playbooks/weekly-insights-review.md)).

## AI digest providers

The weekly digest (and **Generate now** on `/insights`) sends aggregates only and tries providers in order, moving on at the first failure or empty answer. Every step is free-plan friendly:

1. **Gemini** (`gemini-3.5-flash-lite`, through the `aurelia` AI Gateway), only if the `GEMINI_API_KEY` secret is a real key. It is paid from a prepaid balance with auto top-up off, about a cent per digest. A blank key or the placeholder `none` skips it.
2. **Workers AI `@cf/openai/gpt-oss-120b`**: the strongest model on the free Workers AI allowance.
3. **Workers AI `@cf/meta/llama-3.3-70b-instruct-fp8-fast`**: the last resort.

When credit runs out Gemini errors and the digest falls through to the free models. Each digest records the model that produced it. Setup: [Cloudflare setup](docs/playbooks/cloudflare-setup.md#optional-gemini-api-key-for-the-weekly-digest).

## Free-plan design rules

- Dashboard and KPI queries aggregate in SQL (`getMonthlyLedgerLines`, `getLedgerLines(..., { aggregate: true })`) instead of loading every ledger line into JS.
- Bulk work is sliced: CSV imports commit 6 rows per request, and the weekly backup runs as many tiny cron ticks.
- A test D1 shim counts queries (`d1.queryCount`) so budgets are asserted in tests.

## Deploy

One-time provisioning (D1, Backblaze B2, Access, secrets, Razorpay webhook, GitHub Actions token) is in [docs/playbooks/cloudflare-setup.md](docs/playbooks/cloudflare-setup.md). Deploy `aurelia-jobs` first (ops binds to it), then `aurelia-ops`. The GitHub workflow `.github/workflows/deploy.yml` does both once `DEPLOY_ENABLED` is `true`.

## Docs index

- Architecture decisions: [stack](docs/adr/0001-stack.md), [public code, private data](docs/adr/0002-public-code-private-data.md), [money and ledger](docs/adr/0003-money-and-ledger.md), [testing](docs/adr/0004-testing.md)
- Playbooks: [Cloudflare setup](docs/playbooks/cloudflare-setup.md), [add a member](docs/playbooks/add-member.md), [record an expense](docs/playbooks/record-expense.md), [record income](docs/playbooks/record-income.md), [log work](docs/playbooks/log-work.md), [monthly close](docs/playbooks/monthly-close.md), [GST calendar](docs/playbooks/gst-calendar.md), [weekly insights review](docs/playbooks/weekly-insights-review.md), [restore](docs/playbooks/restore.md)
- Known issues: [fix these before turning on Razorpay or YouTube monetisation](docs/known-issues.md)
- Business context: [model](docs/business/business-model.md), [pricing](docs/business/pricing.md), [funnel](docs/business/funnel.md), [KPIs](docs/business/kpis.md), [compliance](docs/business/compliance.md)

**Never commit real business data.**
