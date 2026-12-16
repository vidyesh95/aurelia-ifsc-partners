# GST and tax calendar

Recurring tax dates for the business. The Ops Hub raises an insight shortly before each GST and TDS due date (details below), so you have time to act. Put all of these in your shared calendar as well.

**Verify every date with your CA.** Due dates change with notifications, state rules, and QRMP choices. This page is a planning aid, not a source of truth.

## Monthly calendar

| Day  | What is due                              | Applies to                                                          | Notes                                                                                  |
| ---- | ---------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 7th  | TDS deposit for the previous month       | Anyone who deducted TDS on payments to contractors or professionals | Deposit TDS on time; late deposits attract interest. March deductions are due 30 April |
| 11th | GSTR-1 (outward supplies)                | Monthly filers                                                      | Quarterly (QRMP) filers have a different date; check with CA                           |
| 20th | GSTR-3B (summary return and tax payment) | Monthly filers                                                      | QRMP filers pay quarterly; the due date is usually 22nd or 24th depending on state     |

## Quarterly and periodic dates

| Date                  | What is due                              | Notes                                                                 |
| --------------------- | ---------------------------------------- | --------------------------------------------------------------------- |
| 15 June               | Advance tax instalment (1 of 4)          | Applies only if the entity's tax liability is high enough. CA decides |
| 15 September          | Advance tax instalment (2 of 4)          | As above                                                              |
| 15 December           | Advance tax instalment (3 of 4)          | As above                                                              |
| 15 March              | Advance tax instalment (4 of 4)          | As above                                                              |
| Quarterly (QRMP)      | Quarterly GSTR-1 and GSTR-3B, if on QRMP | Check the QRMP option with CA                                         |
| Quarterly             | TDS return                               | Due dates follow the quarter-end; CA files or confirms                |
| Yearly (after FY end) | GSTR-9 annual return                     | Check the due date for the financial year each year                   |
| Yearly                | Income tax return (ITR)                  | Form depends on entity type; CA decides                               |

## How the Ops Hub helps

- **TDS** (7th of the next month; 30 April for March deductions) and, when **GST registered** is switched on in **Settings**, **GST** return dates get an insight when they are 5 days away or less (a **critical** one when 2 days or less). The nightly job (02:00 IST) creates it. Which GST dates it uses depends on **GST filing** in Settings: monthly (GSTR-1 on the 11th, GSTR-3B on the 20th) or QRMP (quarterly GSTR-1 on the 13th and GSTR-3B on the 22nd, and a PMT-06 payment on the 25th in the other months).
- Advance tax instalments (15 June, 15 September, 15 December, 15 March) are tracked as obligations but do **not** raise an insight. Put them in your calendar. Income tax return, GSTR-9 and quarterly TDS returns are not tracked at all.
- Insights tell you the due date and the step. They do not file anything for you.
- Confirm the monthly GST summary with the CA before each GSTR-1 and GSTR-3B date. See `monthly-close.md`.

## Monthly routine

| When        | Action                                                                     |
| ----------- | -------------------------------------------------------------------------- |
| First week  | Run the monthly close (`monthly-close.md`); send the GST summary to the CA |
| By the 7th  | Confirm TDS for the previous month has been deposited (March: by 30 April) |
| By the 11th | GSTR-1 filed (or confirmed filed by the CA)                                |
| By the 20th | GSTR-3B filed and tax paid (or confirmed by the CA)                        |

## Verify with CA

- [ ] Monthly or QRMP filer: which one applies to us?
- [ ] Which due dates apply to our entity type?
- [ ] Who files each return and who pays each tax?
- [ ] Is advance tax needed for this financial year?
