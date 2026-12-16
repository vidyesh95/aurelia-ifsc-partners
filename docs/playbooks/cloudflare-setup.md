# Cloudflare setup (one-time)

This is the one-time setup for the Ops Hub on Cloudflare. It has two kinds of steps:

- **Founder**: clicks in the Cloudflare and GitHub dashboards, and types secrets yourself.
- **Developer / Claude**: runs the CLI commands in this repo.

Never paste a secret, API token, or service token into a chat. Type secrets directly into the prompt or dashboard.

Work through the steps in order. Each step says who does it.

## 1. Log in to the Cloudflare CLI (developer)

```sh
node_modules/.bin/cf auth login
```

A browser window opens. The founder approves the login.

## 2. Create the D1 database (developer)

Run this to find the exact command for your CLI version:

```sh
node_modules/.bin/cf cli search "create a D1 database"
```

Use the command it returns to create the database. R2 buckets are not created yet; see "R2 (later)" below.

Then put the **database ID** into both config files:

- `apps/ops/cloudflare.config.ts`
- `apps/jobs/cloudflare.config.ts`

Commit the ID only if it is not a secret. Database IDs are not secrets, but keep all other values out of git.

## 3. Run the remote migrations (developer)

```sh
pnpm db:migrate:remote
```

This runs `cf d1 migrations apply <database-id> --dir packages/db/migrations` (`cf` takes the D1 id, not the name) against the real database (without `--local`, `cf` targets the remote one). Check the output shows every migration applied. Then seed the chart of accounts and settings once: run the SQL printed by `accountsSeedSql()` (the same seed `pnpm db:seed:accounts:local` applies locally) against the remote database, using the command from `node_modules/.bin/cf cli search "execute SQL file against a D1 database"`. Do **not** load the demo seed in production.

## 4. Set up Zero Trust (founder, dashboard)

1. Sign in to the Cloudflare dashboard and open **Zero Trust**.
2. Create a **team name** (for example, the business name in short form).
3. Choose the **Free** plan. It supports up to 50 users. Cloudflare may ask for a payment method even on the free plan; this is normal.

## 5. Protect the Ops Hub with Access (founder, dashboard; developer for config)

1. In Zero Trust, go to **Access → Applications**.
2. Protect the `aurelia-ops` Worker. Use either:
   - the **workers.dev Access** toggle on the Worker, or
   - a **self-hosted Access application** pointing at the Worker's address.
3. Add an **Allow** policy with the founders' emails. Use **one-time PIN** or **Google login** as the identity method.
4. Copy the **AUD tag** of the application and your **team domain**.
5. Developer: put the AUD tag and team domain into the text bindings in `apps/ops/cloudflare.config.ts`.

## 6. Create a service token for the CLI (founder, dashboard; developer for storage)

1. In Zero Trust, go to **Access → Service Auth → Service Tokens** and create a token.
2. Copy the **client ID** and **client secret** once. Cloudflare will not show the secret again.
3. Store them in a local `.env` file in the repo. Never commit it. Confirm `.env` is listed in `.gitignore`.
4. Register the mapping of **client ID → founder email** as the `ACCESS_SERVICE_TOKENS` secret, a JSON object such as `{"<client-id>.access":"founder@example.com"}`. The developer runs the command below with the founder present, and the founder types the value at the prompt. The mapped person's role decides what the CLI may do (partner for ledger writes):

   ```sh
   node_modules/.bin/cf workers secrets update ACCESS_SERVICE_TOKENS --worker aurelia-ops --type secret_text
   ```

   > **Run this only after the Worker has been deployed once** (see "Required secrets and the first deploy" below). It cannot set a secret on a Worker that does not exist yet.
   >
   > **Never use `--text <value>`.** It leaves the secret in your shell history. Leave `--text` out and type the value at the masked prompt instead.

   `--type secret_text` is required. Without it `cf` asks you to choose a type, and choosing `secret_key` fails with "--algorithm is required". If nobody will use the CLI yet, the value `{}` is valid (no service tokens).

5. Add the service token to the Access policy (the Service Auth action), so the CLI can call the Ops Hub.

## 7. Create the AI Gateway (founder, dashboard)

1. In the Cloudflare dashboard, go to **AI → AI Gateway**.
2. Create a gateway named **`aurelia`**.
3. The weekly insights job uses this gateway. No other setting is needed for now.

## 8. Create the GitHub Actions deploy token (founder)

The deploy token can publish code to your Cloudflare account, so it is kept in a protected GitHub **environment** instead of in plain repository secrets. Only a run that a named reviewer has approved can read it, and the workflow hands it only to the three steps that need it (migrate, deploy jobs, deploy ops).

1. In the Cloudflare dashboard, create an **API token** scoped to this account only, with the smallest set of permissions:
   - Workers Scripts: Edit
   - D1: Edit
   - R2 is **not** needed while R2 is off (`R2_ENABLED = false`). After you enable R2 (see "R2 (later)"), the buckets are created once by hand and the deploy only attaches them by name. Add **Workers R2 Storage: Edit** only if a deploy then fails with an R2 permission error, and nothing else (no Zone, DNS or account-wide permissions).
2. Do not share the token in chat. Store it only in the GitHub environment below.
3. Create the GitHub environment named `production`:
   1. In GitHub, open the repo, then **Settings → Environments → New environment**, and name it `production` (exactly; the workflow uses that name).
   2. Under **Deployment protection rules**, tick **Required reviewers** and add yourself and at least one other partner (a reviewer can approve their own run; two reviewers keep a stolen account from deploying alone). Optionally restrict **Deployment branches** to `main`.
   3. Under **Environment secrets**, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. Do **not** add them as repository secrets: a repository secret is readable by every workflow, including ones on other branches.
4. From a terminal in the repo, the founder can add them with `gh` instead (it asks for each value; type or paste it into the prompt, never into a chat):

   ```sh
   gh secret set CLOUDFLARE_API_TOKEN --env production
   gh secret set CLOUDFLARE_ACCOUNT_ID --env production
   ```

5. Enable deploys (a repository variable, because the workflow's `if:` is evaluated before the environment is entered):

   ```sh
   gh variable set DEPLOY_ENABLED --body true
   ```

Only set `DEPLOY_ENABLED` to `true` when you are ready for pushes to `main` to deploy. Every deploy then waits in GitHub until a required reviewer approves it. If you previously stored the token as a repository secret, delete that copy (`gh secret delete CLOUDFLARE_API_TOKEN`) and rotate the token.

The workflow also pins `actions/checkout` and `voidzero-dev/setup-vp` to full commit SHAs, so a moved or hijacked tag cannot change what runs. To upgrade one, look up the new tag's commit (`gh api repos/<owner>/<repo>/git/ref/tags/<tag>`; if the object type is `tag`, follow it with `gh api repos/<owner>/<repo>/git/tags/<sha>`) and update both the SHA and the version comment.

## 9. Set up the Razorpay webhook (founder, Razorpay dashboard; developer for secret)

1. In the Razorpay dashboard, go to **Webhooks** and add a webhook.
2. URL: `https://aurelia-jobs.<subdomain>.workers.dev/webhooks/razorpay` (replace `<subdomain>` with your workers.dev subdomain).
3. Events to enable: `payment.captured`, `refund.processed`, and `subscription.*`.
4. Razorpay shows a **webhook secret**. Copy it.
5. Developer: set the secret with the founder present so the founder types it:

   ```sh
   node_modules/.bin/cf workers secrets update RAZORPAY_WEBHOOK_SECRET --worker aurelia-jobs --type secret_text
   ```

   > **Run this only after the Worker has been deployed once** (see "Required secrets and the first deploy" below). It cannot set a secret on a Worker that does not exist yet.
   >
   > **Never use `--text <value>`.** It leaves the secret in your shell history. Leave `--text` out and type the value at the masked prompt instead.

   Type the secret at the prompt. Do not paste it into a chat.

## Required secrets and the first deploy

`cf` treats every secret declared in `cloudflare.config.ts` (`bindings.secret()`) as **required**; there is no optional-secret setting. They are:

| Worker         | Secret                    | Value                                                          |
| -------------- | ------------------------- | -------------------------------------------------------------- |
| `aurelia-jobs` | `RAZORPAY_WEBHOOK_SECRET` | The webhook secret from the Razorpay dashboard                 |
| `aurelia-jobs` | `GEMINI_API_KEY`          | A Gemini key, or the placeholder `none` (see the last section) |
| `aurelia-ops`  | `ACCESS_SERVICE_TOKENS`   | JSON map of service-token client ID to member email, or `{}`   |

A deploy fails with "The following required secrets have not been set" until each exists. Because `cf workers secrets update` only works on a Worker that already exists, the **very first deploy** of each Worker has to carry its secrets in a secrets file, which only the founder creates and which stays **outside the repo**:

1. The founder creates a temporary file in their home folder (not in the repo), for example `~/aurelia-jobs-secrets.env`, with one `NAME=value` line per secret.
2. From `apps/jobs`, deploy with `node_modules/.bin/cf deploy --secrets-file ~/aurelia-jobs-secrets.env`. Do the same for `apps/ops` with its own file.
3. Delete the file immediately afterwards (`rm`), and never paste its contents anywhere.

After that, change or rotate secrets with `cf workers secrets update ... --type secret_text` as shown above, and normal deploys (including GitHub Actions) keep the existing values. The deploy workflow cannot do the first deploy of a new Worker for this reason, so do it by hand once.

## 10. Verify (founder, then developer)

- [ ] **Access works**: open the Ops Hub URL in a private (incognito) window. You should see the Cloudflare Access login, not the dashboard.
- [ ] **Webhook is protected**: send an unsigned POST to the webhook URL (for example, with `curl -X POST <url>`). It should return **401**. A 401 means the signature check is working.
- [ ] **Migrations applied**: the dashboard loads without database errors after login.
- [ ] **Deploy works**: run the deploy workflow manually from GitHub Actions (**Actions → Deploy → Run workflow**), approve the `production` environment prompt as a reviewer, and confirm the run finishes.

## If something goes wrong

- Access shows "access denied": the email in the Access policy does not match the login email. See `add-member.md`.
- Webhook returns 200 for an unsigned request: stop and tell a developer before going live.
- Any secret was pasted into a chat or committed by mistake: rotate it immediately in the provider dashboard, then tell the team.

## R2 (later)

R2 needs a payment method on the Cloudflare account, so it is **off for now**: both configs have `R2_ENABLED = false`, production has no R2 binding, receipt upload is hidden in the Ops Hub, and the weekly backup cron skips with a log warning. D1 Time Travel (30 days) is the recovery path meanwhile. Local development is unaffected: `vp dev` always uses the local R2 simulator.

To turn it on:

1. Enable R2 in the Cloudflare dashboard (this is where the payment method is added). The free allowance is enough for this project.
2. Create the two buckets (command from `node_modules/.bin/cf cli search "create an R2 bucket"`):

   ```sh
   node_modules/.bin/cf r2 buckets create --name aurelia-receipts
   node_modules/.bin/cf r2 buckets create --name aurelia-backups
   ```

3. Set `R2_ENABLED = true` at the top of `apps/ops/cloudflare.config.ts` and `apps/jobs/cloudflare.config.ts`.
4. Redeploy both Workers (jobs first, as usual). No other code change is needed.

## Optional: Gemini API key for the weekly digest

The weekly AI digest tries Google Gemini first (best quality for the money, paid from your prepaid balance). If there is no key, or Gemini fails for any reason (including "out of credit"), it automatically uses the free Workers AI models instead (`gpt-oss-120b`, then Llama 3.3). Nothing breaks either way, so **using Gemini is optional**.

The **secret itself is not optional**, though: `GEMINI_API_KEY` is declared with `bindings.secret()`, and `cf` offers no optional-secret setting, so `cf deploy` refuses to deploy until it exists. If you do not want Gemini, set it to the placeholder value `none` (step 5 below, typing `none` at the prompt). The code treats an empty value and `none` (any case) as "no key" and skips Gemini. Locally, leave `GEMINI_API_KEY=` empty in `apps/jobs/.dev.vars`.

1. **Create the key** (founder): open [Google AI Studio](https://aistudio.google.com/apikey), create an API key for a project that has your prepaid balance.
2. **Restrict it** (founder): in the Google Cloud console, open the key under **APIs & Services → Credentials** and set **API restrictions** to **Generative Language API** only.
3. **Keep auto top-up OFF** (founder): in the billing settings, leave automatic top-up switched off. The prepaid balance is then a hard cap on what the digest can ever cost.
4. **Create the AI Gateway** (developer, once): Cloudflare dashboard → **AI → AI Gateway → Create gateway** named `aurelia` (the name in `AI_GATEWAY_ID`). Gemini calls go through it for logging and rate limits.
5. **Set the secret** (developer, with the founder present so the founder types it):

   ```sh
   node_modules/.bin/cf workers secrets update GEMINI_API_KEY --worker aurelia-jobs --type secret_text
   ```

   > **Run this only after the Worker has been deployed once** (see "Required secrets and the first deploy" below). It cannot set a secret on a Worker that does not exist yet.
   >
   > **Never use `--text <value>`.** It leaves the secret in your shell history. Leave `--text` out and type the value at the masked prompt instead.

   Type the key at the prompt. Never paste it into a chat or commit it.

When the credit runs out, Gemini returns an error and the digest uses free Workers AI from then on. The `model` shown with each digest tells you which one produced it. To stop using Gemini, set the secret to `none` with the same command (do **not** delete it, or the next deploy fails).

## Local development and cron triggers

`pnpm dev` runs both Workers locally (ops on 5173, jobs on 8788) with the shared state in `.local-state/`; secrets come from `apps/*/.dev.vars` (copy the `dev.vars.example` files). There is no AI binding locally, so the digest logs "AI binding not available" and reports zero counts.

To fire a cron locally, post its expression to the jobs dev server's local explorer API:

```sh
curl -X POST "http://localhost:8788/cdn-cgi/local/explorer/api/local/scheduled?worker=aurelia-jobs" \
  -H 'content-type: application/json' -d '{"cron":"30 20 * * *"}'
```

The route is `POST /cdn-cgi/local/explorer/api/local/scheduled?worker=aurelia-jobs` and the body is `{"cron":"..."}`. Use one of the three configured expressions: `30 20 * * *` (daily rules and KPI snapshots), `30 21 * * 0` (weekly AI digest), `* 21-23 * * 0` (backup tick: every minute for 3 hours, Monday 02:30-05:29 IST). An expression that is not configured is logged as "unknown cron" and ignored. This route exists only in local dev, not in production.
