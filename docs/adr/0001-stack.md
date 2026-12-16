# 0001: Stack

- **Status**: Accepted
- **Date**: 2026-12-16

## Context

The Ops Hub is an internal dashboard for finance (double-entry ledger, P&L, GST), work and contributions, and insights and ideas. It needs live data, login, forms, a public webhook, and scheduled jobs. The team is small, so the stack must be simple to run, cheap, and easy to hand over.

## Decision

- **TypeScript 7** (native `tsc`). typescript-eslint is not available for it yet, so linting uses **Oxlint** through **Vite+**.
- **Vite+ (`vp`)** for the toolchain: `vp check` runs oxfmt and oxlint, `vp test` runs Vitest 5, and `vp run` runs package scripts. One tool instead of many.
- **pnpm 12 monorepo**.
- **Cloudflare `cf` CLI** with a `cloudflare.config.ts` file per app. No wrangler config.
- **vinext** (Vite-based Next.js App Router) for the `apps/ops` dashboard, instead of a static Astro site. The dashboard needs live data, authentication, and forms. A static site would need a separate API and auth for all of these.
- **D1 (SQLite) with Drizzle** for the database.
- **Two Workers**:
  - `apps/ops` (`aurelia-ops`): the dashboard. It sits fully behind Cloudflare Access.
  - `apps/jobs` (`aurelia-jobs`): the Razorpay webhook and the cron jobs.
- **Backblaze B2 (S3-compatible API)** for file storage: receipts (ops) and weekly backups (jobs), in a private bucket reached only through the Workers (SigV4 over `fetch` with `aws4fetch`, no presigned URLs for browsers). Cloudflare R2 is not used in production because it needs a payment method; it is simulated locally by `vp dev`. The small `BlobStore` interface lives in `packages/db/src/blob` (`@aurelia/db/blob`), with a B2 implementation and a dev-only R2 implementation.
- **Workers AI through an AI Gateway** (`aurelia`) generates the weekly insights.

### Why two Workers

- The dashboard is fully behind Access, so nothing in it is public.
- The only public surface is the Razorpay webhook, which is verified with an HMAC signature.
- Crons run independently of vinext. A dashboard deploy or outage does not stop webhooks or the weekly digest.

## Consequences

- Positive: one toolchain, one language, low cost, clear security boundary.
- Negative: TS 7 and Vite+ are newer; some tooling (typed ESLint rules) is not available. Vinext is a Vite-based reimplementation of Next.js and may lag Next.js features.
- Watch: if the dashboard needs public pages later (for example, a marketing site), add them as a separate app rather than opening up `aurelia-ops`.
