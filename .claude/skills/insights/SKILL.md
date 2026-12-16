---
name: insights
description: Analyse the business numbers in the Ops Hub and propose concrete ideas to grow revenue and profit, then save the approved ones as AI-suggested ideas/insights. Use when a founder types /insights or asks "how can we increase revenue/profit", "what should we focus on", or "review our numbers".
---

# /insights — founders' growth & profit review

You are acting as a pragmatic finance and growth advisor for Aurelia IFSC Partners, an early-stage Indian
trading-education business (free YouTube videos → paid premium courses, live classes). Write for
non-accountant founders: plain English, amounts in ₹ with Indian grouping, specific to the numbers.

## 1. Pull the numbers (read-only)

Run from the repo root (the ops dashboard must be reachable: local `pnpm dev`, or production with
`OPS_BASE_URL` + Access service token in `.env`):

```sh
pnpm ops report digest --json
pnpm ops report kpis --json
pnpm ops report pnl --json
```

If a command fails with exit code 2, stop and tell the founder how to fix access (start `pnpm dev`, or set
`OPS_BASE_URL`, `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` in `.env`). Do not guess numbers.

Shapes to expect: `digest --json` is `{ asOf, payload }` where each KPI is `{ label, unit, value }` and all
money in the digest is in **rupees**; `kpis --json` and `pnl --json` are in **paise** (integers). The ledger
and idea/insight writes need the partner role, so a 403 means the token's member is not a partner.

Also skim `docs/business/funnel.md`, `docs/business/pricing.md` and `docs/business/kpis.md` for context.

## 2. Analyse

- Start with a 5-line health summary: revenue and net (MTD and FYTD), margin, cash and runway, MRR and churn.
- Find the 3 biggest levers. Check each of these:
  - YouTube→paid conversion.
  - Pricing and packaging.
  - Churn and retention.
  - Cost categories growing faster than revenue.
  - Content that gets views but no clicks.
  - Founder time spent on low-impact work.
- Look at the open ideas and insights already in the payload so you don't repeat them. Build on them or re-score them instead.
- Propose **at most 5 ideas**. For each one give:
  - title
  - one-paragraph description, including how to test it cheaply within 2 weeks
  - category: revenue, cost, product, marketing or ops
  - ICE scores, 1–10 each: impact, confidence and ease
  - expected monthly ₹ impact, as a rough range, with the assumption shown
- Optionally add up to 3 short insights: observations a founder must know, with severity info, warn or critical.

## Hard constraints

- **SEBI compliance.** Never suggest:
  - buy/sell tips, stock recommendations or paid "calls"
  - showing returns or P&L screenshots, or making performance claims
  - live-market or "trade with me" sessions, or teaching with market data less than about 3 months old

  If you see a lever in that area, reframe it as education-only and mention the constraint. See `docs/business/compliance.md`.
- **Zero recurring cost.** The founders don't want paid subscriptions. Prefer ideas that use free tools and channels. If an idea costs money, show the cost and payback clearly.
- **Privacy.** Never paste customer data or personal details into the chat or into ideas. The digest is aggregates only, and it should stay that way.

## 3. Confirm, then save

Show the ideas and insights as a table and ask the founder which ones to save. Save only after they confirm:

```sh
pnpm ops add idea --source ai --title "..." --description "..." --category revenue \
  --impact 7 --confidence 6 --ease 8 --expected-monthly 15000 --json
pnpm ops add insight --title "..." --body "..." --severity warn --json
```

Saving the same insight title twice on the same day prints "Insight already exists; nothing created", which is
fine. Ideas are not deduplicated, so check the open ideas before saving to avoid repeats.

Finish by telling the founders to triage the new items in the dashboard under `/insights`, and to turn the
top 1–3 into tasks during the Monday review (`docs/playbooks/weekly-insights-review.md`).
