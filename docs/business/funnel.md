> Template — keep confidential numbers out of this public repo; record real figures in the Ops Hub.

# Funnel

The path a viewer takes from a free YouTube video to a paying member:

```
YouTube viewer → Community member (WhatsApp / Telegram / email) → Free lesson or webinar attendee → Paid buyer
```

## Stages

| #   | Stage                          | Metric                                  | Where it comes from in the Ops Hub                               | Conversion to next stage                    |
| --- | ------------------------------ | --------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------- |
| 1   | YouTube viewer                 | Unique viewers, watch time, subscribers | `/content` (YouTube figures entered or imported)                 | Viewers who join the community              |
| 2   | Community member               | Community joins per month, by source    | `/content` (community counts); tagged source on sign-up          | Members who attend a free lesson or webinar |
| 3   | Free lesson / webinar attendee | Registrations, attendees                | `/content` (event counts)                                        | Attendees who buy                           |
| 4   | Paid buyer                     | New paid subscriptions and cohort seats | `/finance` (Razorpay webhook entries) and `/insights` for trends | Paid buyers who renew                       |

_Use the same source tags across stages so the Ops Hub can connect a paid order back to its first touch._

## Levers per stage

### 1. YouTube viewer → community

- Put one clear call to action in the first 30 seconds and in the pinned comment.
- Give a free, useful resource (a checklist or workbook) in exchange for joining.
- Use a unique link per video so you can see which videos bring members.

### 2. Community → free lesson or webinar

- Send a short welcome sequence (3 messages over 7 days) that points to one free lesson.
- Schedule the free lesson on a fixed day and time; repeat the reminder 24 hours and 1 hour before.
- Ask one question in the community each week to keep people active.

### 3. Free lesson → paid

- End each free lesson with a single, honest description of what the paid course covers and who it is for.
- Show the syllabus, not performance results. Do not show P&L screenshots or claim returns (see `compliance.md`).
- Offer one clear option (for example, Premium monthly or the next cohort) with a deadline you actually keep.

### 4. Paid → renewed (retention)

- Send an onboarding message in the first 48 hours that points to the first lesson.
- Check in at day 14 and day 30 and ask one question about what they want next.
- Track 30-day churn in `kpis.md`; a rising churn rate is a product signal, not only a sales signal.

## Review cadence

- Weekly: check stage 1 to 2 and stage 2 to 3 conversion in the Ops Hub.
- Monthly: check stage 3 to 4 and CAC (see `kpis.md`).
- Each change: write it in `/insights` as an idea with an ICE score, then test it for two weeks before deciding.
