> Template — keep confidential numbers out of this public repo; record real figures in the Ops Hub.

# KPIs

Plain-English definitions and formulas for every KPI in the Ops Hub.

> **Canonical definitions live in `packages/core/src/kpis.ts` (`KPI_DEFINITIONS`).** If this page and the code disagree, the code wins. Update this page when the code changes.

Unless stated otherwise: money is in INR, calculated from integer paise, and finance KPIs use the Indian financial year (1 April to 31 March). Revenue and expenses are ex-GST unless marked otherwise.

## Finance

| KPI                           | What it means                                      | Formula                                                                 |
| ----------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------- |
| Revenue MTD                   | Income earned so far this calendar month           | Sum of ex-GST income in the current month                               |
| Revenue FYTD                  | Income earned so far this financial year           | Sum of ex-GST income from 1 April to today                              |
| Expenses                      | Money spent on running the business                | Sum of ex-GST expenses in the period                                    |
| Net profit                    | What is left after expenses                        | Revenue − Expenses, for the same period                                 |
| Margin                        | Share of revenue kept as profit                    | Net profit ÷ Revenue                                                    |
| Cash                          | Money available in business bank and cash accounts | Sum of balances of the cash and bank accounts in the ledger             |
| Avg monthly burn (3m)         | Average net cash going out each month              | Over the last 3 completed months: average of max(0, cash out − cash in) |
| Runway (months)               | How long the cash lasts at the current burn        | Cash ÷ Avg monthly burn. Shown as "n/a" if burn is zero or negative     |
| Cost growth by category (MoM) | Which costs are rising                             | (This month's spend in category − last month's) ÷ last month's spend    |

## Subscriptions and customers

| KPI                  | What it means                                    | Formula                                                                                  |
| -------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| MRR                  | Predictable monthly subscription revenue         | Sum of monthly value of active subscriptions (annual plans ÷ 12) at the end of the month |
| Active subscriptions | Paying members right now                         | Count of subscriptions with status active on the given date                              |
| Churn (30d)          | Share of members who left in the last 30 days    | Members who cancelled or lapsed in the last 30 days ÷ active subscriptions 30 days ago   |
| ARPU                 | Average revenue per paying member per month      | MRR ÷ Active subscriptions                                                               |
| CAC (3m)             | Cost to win one paying member                    | (Ads + marketing spend over 3 months) ÷ New subscriptions over 3 months                  |
| LTV                  | Expected revenue from one member over their life | ARPU ÷ monthly churn rate                                                                |
| LTV:CAC              | Whether acquisition pays back                    | LTV ÷ CAC. **Target: 3 or more**                                                         |

Notes:

- Monthly churn must be a monthly rate. If you use the 30-day churn, it is already monthly.
- If churn is zero, LTV is not meaningful. Show "n/a" instead of a huge number.

## Funnel and content

| KPI                       | What it means                                         | Formula                                                                                                                     |
| ------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| YouTube → paid conversion | How many YouTube-reached people become paying members | New paid members whose first touch was YouTube ÷ YouTube-attributed community sign-ups in the same period (see `funnel.md`) |
| Revenue per video         | What one video earns, on average                      | (AdSense revenue + sales tagged to the video) ÷ Videos published in the period                                              |

## Team and time

| KPI                      | What it means                               | Formula                                                                           |
| ------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------- |
| Revenue per founder-hour | How much revenue each founder hour produces | Revenue in the period ÷ Founder hours logged in the same period (from `log-work`) |

Founder hours are only as good as the logging. See `docs/playbooks/log-work.md`.

## Targets and review

- Review finance KPIs in the monthly close (`docs/playbooks/monthly-close.md`).
- Review funnel and subscription KPIs weekly in the Monday insights review (`docs/playbooks/weekly-insights-review.md`).
- Targets (for example, runway of at least `[__]` months, LTV:CAC of 3) are set by the partners. Record them in the Ops Hub settings, not in this file.
