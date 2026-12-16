> Template — keep confidential numbers out of this public repo; record real figures in the Ops Hub.

# Compliance checklist

**Not legal or tax advice — verify every item with your CA and a securities lawyer; rules change.**

Tick each item only after your CA or lawyer has confirmed it for your entity and products. Record the date and the adviser's name in the Ops Hub, not here.

## GST

- [ ] Check the registration threshold: ₹20 lakh aggregate turnover for services (₹10 lakh in special-category states).
- [ ] Decide whether to register voluntarily before the threshold is crossed (a voluntary registration has consequences; ask your CA).
- [ ] Confirm the GST rate for each product: 18% on online education and coaching by private providers (verify per product).
- [ ] Issue invoices with GSTIN, place of supply, invoice number and date, taxable value, and GST split (CGST + SGST for intra-state, IGST for inter-state).
- [ ] File GSTR-1 (outward supplies): monthly by the 11th, or quarterly under QRMP.
- [ ] File GSTR-3B (summary return and tax payment): monthly by the 20th, or under QRMP by the 22nd or 24th depending on state.
- [ ] File the annual GSTR-9 by the due date for the financial year (check the current year's date).
- [ ] Claim input tax credit (ITC) only on business expenses with a valid tax invoice, and only where the rules allow.
- [ ] Reconcile the Ops Hub GST summary with GSTR-1 and GSTR-3B before filing.

## TDS

- [ ] When paying contractors, deduct TDS under section 194C where applicable.
- [ ] When paying professionals or technical services (for example, a designer or a CA), check section 194J.
- [ ] Deposit TDS by the 7th of the following month. The exception is March deductions, which are due by **30 April**.
- [ ] File quarterly TDS returns and issue the TDS certificates on time.
- [ ] Keep PAN and a signed contract or invoice for each payee.

## Income tax

- [ ] Pay advance tax instalments where applicable: 15 June, 15 September, 15 December, 15 March.
- [ ] Choose the right ITR form for the entity type (partnership firm, LLP, company, or individual partner). Your CA decides.
- [ ] Keep books of account for the period required by law.
- [ ] Record each partner's profit share in the Ops Hub using `profit_share_bp`. It must match the partnership deed or LLP agreement.

## SEBI rules for trading educators

- [ ] Giving buy or sell recommendations, or investment advice, for a fee requires SEBI registration as an Investment Adviser (IA) or Research Analyst (RA). Pure education is not advice, but the line is strict.
- [ ] SEBI's August 2024 circular restricts regulated entities from associating with unregistered persons who give advice or make return or performance claims. Pure education is carved out only if there is **no advice, no recommendations, and no performance claims**.
- [ ] SEBI's January 2025 clarification: educators may use market price data in teaching only with a lag of at least 3 months. No live-market calls, no live trade signals, no "trade with me" sessions.
- [ ] Use a disclaimer on every video and every course or product page (see the disclaimer text in your content templates; have your lawyer approve it).
- [ ] Do not show P&L screenshots, account statements, or screenshots of trades.
- [ ] Do not claim returns, profits, win rates, or guaranteed outcomes, in video, thumbnails, titles, ads, or sales copy.
- [ ] Do not recommend specific stocks, options, or other instruments as trades.
- [ ] Keep a content review checklist (below) before publishing anything.

### Content review checklist (before publishing)

- [ ] Is this education (concepts, process, risk) rather than advice?
- [ ] Is any market example at least 3 months old?
- [ ] Are there no return, profit, or win-rate claims, and no screenshots of P&L?
- [ ] Does the disclaimer appear on the video or page?
- [ ] Is any sponsorship or affiliate link disclosed?
- [ ] Has a second founder reviewed it?

## Data protection (DPDP Act 2023)

- [ ] Identify what student and customer personal data you hold (name, email, phone, payment reference, progress).
- [ ] Collect only what you need for the service (purpose limitation).
- [ ] Give a clear notice and get consent where required; keep a record of consent.
- [ ] Allow people to ask for access, correction, and deletion of their data, and respond within the timelines in the law.
- [ ] Store personal data only in the protected Cloudflare D1 database and Cloudflare Access-protected tools. Do not export it into spreadsheets shared with others.
- [ ] Keep personal data and real figures out of this public repository (see `docs/adr/0002-public-code-private-data.md`).
- [ ] Note the breach process: who to tell, and how fast. Ask your lawyer for the current timelines, which are being phased in.

## Entity and agreements

- [ ] Partnership deed or LLP agreement covers the profit share. The `profit_share_bp` values in the Ops Hub must match it exactly.
- [ ] Partners' roles, decision rights, and exit terms are written down.
- [ ] IP assignment: founders and contractors assign rights in course content, videos, and materials to the business.
- [ ] Contractor agreements: scope, deliverables, payment terms, confidentiality, and IP assignment.
- [ ] Sponsorship and affiliate contracts reviewed for SEBI and disclosure rules.
- [ ] Terms of service, refund policy, and privacy notice published on the site before launch.

## Review schedule

- Quarterly: walk through this checklist with the CA.
- Before any new product, price, or sponsorship: run the content review checklist and the SEBI items.
- Whenever a rule changes: update this file and note the change date.
