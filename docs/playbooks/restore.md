# Restore the database after a mistake or a loss

Use this when data was deleted or corrupted. Do it with a developer; it changes the live database. **Stop first and tell the other founders**, so nobody keeps entering data while you restore.

Two options, in this order:

1. **D1 Time Travel**: rewinds the whole database to an exact moment. Fastest and most accurate. Works for the last 30 days.
2. **B2 backups**: weekly copies of every table in the private Backblaze B2 bucket. Use these when Time Travel cannot help (older than 30 days, or the database was deleted). Backups only run once B2 is set up (see "Backblaze B2 storage" in `cloudflare-setup.md`); until then Time Travel is the only recovery path.

Never experiment on the live database. When unsure, restore into a **new, empty** D1 database first and look at it.

## 1. Restore with D1 Time Travel (first choice)

Find the exact command for your CLI version:

```sh
node_modules/.bin/cf cli search "restore D1 database to a point in time"
```

It returns `cf d1 time-travel restore`. The database is identified by its **ID** (not its name).

1. Write down the current bookmark, so you can undo the restore if you pick the wrong time:

   ```sh
   node_modules/.bin/cf d1 time-travel get-bookmark <database-id>
   ```

2. Pick the time just **before** the problem (an ISO 8601 UTC time, for example `2026-12-14T09:30:00Z`; remember IST is UTC+5:30). You can check your command first with `--dry-run`, which only validates the arguments and prints the command; it does not show what the restore would change:

   ```sh
   node_modules/.bin/cf d1 time-travel restore <database-id> --timestamp 2026-12-14T09:30:00Z --dry-run
   ```

3. Restore for real (you can pass either `--timestamp` or `--bookmark`):

   ```sh
   node_modules/.bin/cf d1 time-travel restore <database-id> --timestamp 2026-12-14T09:30:00Z
   ```

4. Check the dashboard: totals, the latest entries, the member list.
5. Changed your mind? Restore again with `--bookmark <the bookmark from step 1>`.

Everything written after the chosen time is gone, including Razorpay payments. Razorpay retries failed webhooks for about a day, but already-accepted ones are not resent. After a restore, import any missing payments from the Razorpay dashboard export.

## 2. Restore from the B2 backups

### What the backup is

The `aurelia-jobs` worker backs up every table to the private Backblaze B2 bucket (under the `backups/` prefix) every **Monday between 02:30 and 05:30 IST** (Sunday 21:00-23:59 UTC). Each backup is a folder:

```
backups/2026-12-15/manifest.json        # row counts, columns, table order, migrations
backups/2026-12-15/members.ndjson       # one JSON object per line
backups/2026-12-15/journal_lines.ndjson
backups/2026-12-15/journal_lines.part-0002.ndjson   # big tables continue in numbered parts
...
```

- The backup is written in small slices (the free Workers plan allows very little CPU per run), so it is **not a single-moment snapshot**: a table read late can include a row added after an earlier table was read. This is one more reason to try Time Travel first.
- `manifest.json` is written **last**. A folder without a manifest is an unfinished backup: use the previous week's.
- Backups older than 84 days are deleted automatically (also consider the bucket lifecycle rule in `cloudflare-setup.md`).
- Each cron tick makes at most 40 calls in total to D1 and B2 combined, which keeps both the 50 subrequest and the 50 D1 query free-plan limits safe.
- **Capacity: about 90,000 rows per week.** The free Workers plan allows 10 ms of CPU per invocation, so each cron tick copies at most 500 rows. The cron fires every minute for 3 hours (`* 21-23 * * 0`), which is 180 ticks, and 180 x 500 = 90,000 rows. A finished backup costs one cheap database read on each remaining tick. This is plenty for the first years of an Ops Hub, but a database larger than that cannot finish in one window.
- **If a backup does not finish**, the nightly job (02:00 IST) adds a **warn** insight "Last weekly backup did not finish". Check the `aurelia-jobs` logs for backup errors. If the database has outgrown 90,000 rows, widen the window in `apps/jobs/cloudflare.config.ts` and `src/crons.ts` (for example `* 20-23 * * 0` for 240 ticks), or move to Workers Paid and raise `DEFAULT_BACKUP_BUDGET`. Until a backup completes, use the previous week's folder and Time Travel.
- Backups contain real personal data (names, emails). Keep the downloaded folder private and delete it afterwards.

### Restore steps

1. **Download** the folder you want (the manifest plus every file it lists). Use the Backblaze console (**Browse Files → backups → the date folder**), the [Backblaze `b2` CLI](https://www.backblaze.com/docs/cloud-storage-command-line-tools) (`b2 sync` or `b2 file download` for the `backups/<date>/` folder), or any S3-compatible tool pointed at the bucket's S3 endpoint (for example [rclone](https://www.backblaze.com/docs/cloud-storage-integrate-rclone-with-backblaze-b2) or `aws s3 sync --endpoint-url`). Use a Backblaze application key that can read the bucket, entered at the tool's own prompt or config, never pasted into chat. Put every file in one local folder, for example `~/restore/2026-12-15/`.

2. **Generate SQL** from the folder:

   ```sh
   pnpm --filter @aurelia/jobs restore ~/restore/2026-12-15 --out ~/restore/sql
   ```

   This prints how many files it wrote. It only reads files and writes SQL; it never touches a database. It checks every table's row count against the manifest and stops if anything is missing. Tables are written in foreign-key order, a handful of rows per statement, so each file is small enough for D1.

3. **Prepare an empty database** with the schema only (migrations applied, **no seed data**). For a brand-new database:

   ```sh
   node_modules/.bin/cf cli search "create a D1 database"
   node_modules/.bin/cf cli search "apply D1 migrations"
   ```

   Use the commands it returns, with `--dir packages/db/migrations`. Do not run the accounts seed: the backup already contains the accounts and settings.

4. **Load the SQL files in order** (`0001-...sql`, `0002-...sql`, and so on). Find the command with:

   ```sh
   node_modules/.bin/cf cli search "execute SQL file against a D1 database"
   ```

   Each file starts with `PRAGMA defer_foreign_keys = on`, so inserts inside one file can be in any order. If a file fails, fix the cause and rerun **from the beginning on a fresh database**; do not skip files.

5. **Check** row counts against `manifest.json` (`select count(*) from journal_entries`, and so on), then open the dashboard and compare the P&L for a month you know.

6. **Point the apps at it**: put the new database's ID into `apps/ops/cloudflare.config.ts` and `apps/jobs/cloudflare.config.ts`, then deploy. Keep the old database until you are sure.

Options for the script: `--rows <1-100>` rows per INSERT (default 40), `--on-conflict fail|ignore|replace` (default `fail`; use `ignore` only if you are topping up a partly filled database and understand what is skipped).

### What is not in the backup

- Receipts and invoices (the `receipts/` files in the B2 bucket; the database only holds their keys). They are not copied by the weekly backup: download them with the same tools if you need a separate copy.
- Secrets and Cloudflare Access settings. These live in Cloudflare, not in D1.
- The backup's own progress marker (`settings.backup_state`); it is deliberately left out.

## After any restore

- Let the daily job rebuild KPI snapshots and insights (it runs every night at 02:00 IST). (Locally you can trigger it with `POST /cdn-cgi/local/explorer/api/local/scheduled?worker=aurelia-jobs` and body `{"cron":"30 20 * * *"}`; see the README. That route does not exist in production.)
- Tell the other founders what time the data was restored to, so they can re-enter anything from after that point.
