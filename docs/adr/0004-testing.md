# 0004: Testing

- **Status**: Accepted
- **Date**: 2026-12-16

## Context

The Ops Hub runs on Cloudflare Workers with D1 (SQLite). Tests need to check the database code against the real migrations, and the same tests should run quickly on a developer machine and in CI.

The obvious tool, `@cloudflare/vitest-pool-workers`, runs tests inside the workerd runtime. It requires **Vitest 4**. The repository uses **Vitest 5** through Vite+.

## Decision

- **Unit and integration tests use Vitest 5**, run through Vite+ (`pnpm test` → `vp test`).
- **Integration tests run in Node** against a **D1-compatible shim** built on `node:sqlite`. The shim exposes the D1 API the app uses, so the app code is the same as in production.
- **The integration tests apply the real migrations** from the repository, in order, to a fresh in-memory database for each test file. The schema under test is the schema that ships.
- **The real workerd runtime is checked by end-to-end tests run against local `pnpm dev`.** This covers the bindings, Access headers, and the webhook route in the real runtime.

### Rules

1. Money logic (posting rules, GST, profit split) must have tests with fixed inputs and expected paise values.
2. Every webhook handler has a test for a valid signature, an invalid signature (expect 401), and a repeated `external_ref` (expect no duplicate).
3. Tests use fake data only (see `0002-public-code-private-data.md`).
4. Do not mock the database in integration tests. Use the shim with real migrations.

## Consequences

- Positive: tests run fast in Node with no runtime setup, use the real schema, and work in CI.
- Negative: the shim is not D1. Behaviour that differs between `node:sqlite` and D1 can slip through. The local `pnpm dev` E2E check covers the real runtime.
- Revisit: when `@cloudflare/vitest-pool-workers` supports Vitest 5, move the integration tests into the workerd pool and remove the shim.
