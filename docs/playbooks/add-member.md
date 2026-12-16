# Add a member

Use this to add a founder, employee, or contractor. Do it in **two places**: the Ops Hub (what they can see and how profit is split) and Cloudflare Access (whether they can log in at all).

## Before you start

You need:

- Their full name.
- The email address they use to log in to Cloudflare Access. **It must match exactly**, including capitals and the domain. A different email means they cannot log in.
- Their role (see below).
- Their profit share, if they are a partner, as a percentage.

## Roles

| Role        | Can do                                                                                                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Owner**   | Everything, including adding members and setting profit shares                                                                                                                       |
| **Partner** | The whole ledger (add expenses and income, imports, receipts, reversals, exports), reports, budgets, settings, products, generating insights. Cannot change members or profit shares |
| **Member**  | Log work, own tasks (tasks assigned to or created by them), triage insights, add and edit ideas and content. Cannot see finance                                                      |
| **Viewer**  | Read-only: dashboard (without finance), work board, team, content, insights                                                                                                          |

Only an **owner** can add or edit members (this page). Give the lowest role that does the job. Contractors are usually **Member** or **Viewer**; only partners should be **Partner**.

The same roles apply to the CLI: the person the service token is mapped to (`ACCESS_SERVICE_TOKENS`) acts with their role. Adding ledger entries, ideas, insights and imports from the CLI needs **Partner**; `log-work` and `tasks` need **Member**.

## Profit share

In the Ops Hub you enter profit shares as **percentages** in the **Profit shares** form on **Team** (`/team`). The app stores them as basis points (bp; 100 bp = 1%), which is how the database, the API and the code refer to them.

| You want                  | Enter in the form | Stored as |
| ------------------------- | ----------------- | --------- |
| 50%                       | 50                | 5000 bp   |
| 25%                       | 25                | 2500 bp   |
| 12.5%                     | 12.5              | 1250 bp   |
| 0% (not a profit partner) | 0                 | 0 bp      |

The shares of all members must total exactly **100%** (10000 bp), and all changes save together or not at all. The numbers must match the partnership deed or LLP agreement exactly. Ask your CA if you are unsure.

Profit share is only for partners. Do not give contractors a profit share. Pay contractors under their contract (see `docs/business/compliance.md`).

## Step 1: add them in the Ops Hub

1. Open **Team** (`/team`) and click **Add member**.
2. Enter name, email (matching the Cloudflare Access login), and role (**Access role**), and the **Type** (partner, employee or contractor).
3. Click **Add member**. New members start at a 0% profit share.
4. For a partner, open the **Profit shares** form on the same page, enter the percentages for everyone, and click **Save profit shares**. The total must be exactly 100.
5. Check that the list shows the right shares.

## Step 2: allow their email in Cloudflare Access

1. Ask a developer or the owner to open **Cloudflare Zero Trust** for the team.
2. Go to **Access → Applications** and open the Ops Hub application (the `aurelia-ops` Worker).
3. Open the **Allow** policy and add their email to the list of allowed emails.
4. Save.
5. Ask the new member to open the Ops Hub in a private (incognito) window. They should see the Access login, and after the one-time PIN or Google login, the dashboard.

If they see "access denied", the email in the Access policy does not match the email you entered in the Ops Hub, or the spelling is different.

## Removing a member

1. In **Team**, edit the member and untick **Active** (do not delete, so the history stays).
2. Remove their email from the Access policy.
3. If they had a profit share, check with the partners and the CA before changing the split. Changing a share mid-year needs the partnership deed to be updated first.

## Checks

- [ ] Email matches the Access login exactly.
- [ ] Role is the lowest that does the job.
- [ ] Profit shares total 100% across partners and match the agreement.
- [ ] They can log in from an incognito window.
