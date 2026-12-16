# Log work

Log the hours you spend on the business and the deliverables you finish. This feeds the **contribution report** in `/contributions`, which shows who did what, and it feeds the revenue-per-founder-hour KPI.

## Why it matters

- **Transparency**: everyone can see who is carrying which work.
- **Fairness in roles**: contributions show where help is needed. They do not decide profit share.
- **Better decisions**: revenue per founder-hour tells you which activities pay back.

Profit is split by the partnership profit share (`profit_share_bp`), **not** by hours. Hours are a record of work, not a payout formula.

## How to log work

### In the dashboard

1. Open **Work** (`/work`) and click **Log hours**.
2. Fill in:
   - **Time spent**: for example `1.5`, `1:30` or `90m`.
   - **Task (optional)**: pick the task from the list. If no task fits, ask the partner who owns the area to create one.
   - **What did you work on**: one short sentence (for example, "edited lesson 4 and wrote thumbnail copy").
   - **Link to the result (optional)**: the finished video, document or page.
   - **Date**: the day you did the work (not in the future).
3. Save.

### From the command line

```sh
pnpm ops log-work --hours 2 --task <id> --note "Edited lesson 4 and wrote thumbnail copy" --url https://example.com/lesson-4
```

- `--hours` (decimal, like `1.5`) or `--minutes` (whole number, like `90`): give exactly one of them.
- `--note` (required): one short sentence, in quotes.
- `--task`: the task ID (`pnpm ops tasks` lists yours; add `--everyone` for all).
- `--url`: link to the finished item.
- `--date YYYY-MM-DD`: the day you worked (default: today, IST).

The time is always logged for the person the API token belongs to. You need at least the **member** role.

## Log deliverables

When you finish something that others will use (a video, a course module, a workbook, a campaign), put the link to it in **Link to the result (optional)** (or `--url`) when you log the time, and mark the task **Done**. Finished tasks and published content are what the contribution report counts as output alongside hours.

## Rules

- Log work **the same week** you do it. Memory is not accurate after a month.
- Log real hours only. Do not round up.
- Do not put client names, student names, or personal details in notes. Notes are for work, and the repo is public (see `docs/adr/0002-public-code-private-data.md`). Notes live in the private Ops Hub, but keep them neutral anyway.
- Do not log personal time (sleep, study for a job, errands).

## Checks

- [ ] Every week, you have logged the hours you worked.
- [ ] Each entry has a short note, and a task when one fits.
- [ ] Finished deliverables are linked and their tasks marked Done.
