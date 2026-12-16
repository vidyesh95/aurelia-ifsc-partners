# 0002: Public code, private data

- **Status**: Accepted
- **Date**: 2026-12-16

## Context

This repository is **public**, so anyone can read its code and its full git history. The business data (revenue, expenses, bank details, student data, contributions, and ideas) is confidential. It must never reach the repository.

The real data lives only in **Cloudflare D1**, protected by **Cloudflare Access**. The repository holds code and documentation only.

## Decision

The repository holds **code only**. The following never go into git:

- Real financial figures: revenue, expenses, prices, payouts, cash balances, profit shares.
- Exports: CSV exports, bank statements, Razorpay settlement files, invoices with real names or GSTIN.
- Database files: `*.sqlite`, `*.db`, and any local D1 state.
- Secrets: `.env`, `.dev.vars`, API tokens, service-token secrets, webhook secrets.
- Student and customer personal data.

### Rules

1. **No real figures** in docs, tests, fixtures, or comments. Use templates with placeholders (`₹____`).
2. **The demo seed is clearly fake.** Seed data uses obviously made-up names (for example, "Demo Member") and round test amounts. It must never be copied from real data.
3. **Exports stay outside the repo.** Save exports to a folder outside the repository.
4. **Secrets go in local files that git ignores** (`.env`, `.dev.vars`) or in GitHub and Cloudflare secrets. Never in code, never in chat.
5. **Tests use fixtures that are fake.** A test that needs realistic amounts uses generated values.
6. **If real data is committed by mistake**, do not just delete it in a new commit. The history is public. Rotate any exposed secret at once, and rewrite history with the team's agreement.

### Pre-push check

Run this before every push. It prints any forbidden file that git tracks. The CI pipeline runs the same check.

```sh
git ls-files | grep -E '\.(sqlite3?|db)$|\.dev\.vars|(^|/)\.env($|\.)' | grep -v -E '(^|/)\.env\.example$'
```

If the command prints anything, do not push. Remove the file from git with `git rm --cached <file>`, add it to `.gitignore`, and check the history.

## Consequences

- Positive: the code can be shared, reviewed, and open-sourced without exposing the business.
- Negative: contributors must keep real data out of issues and pull requests too (see `.github/ISSUE_TEMPLATE/config.yml` and the pull request template).
- Watch: the pattern blocks `.env` and every `.env.*` file except `.env.example`, which holds placeholder names only. Keep the CI workflow and this pre-push check in sync.
