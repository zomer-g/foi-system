# HTL bridge API (read-only)

A read-only REST API over Freedom of Information requests that are tracked in Salesforce. One token = one Salesforce user:
every answer contains only the requests (cases) that user owns, with their reply cases and emails. Nothing can be changed
or sent through this API.

Base URL: `https://foi-zomerg.xhostd.app/bridge/api/v1`

**Requests vs. plain email.** Salesforce opens a case for every email that reaches the user's mailbox (notifications,
newsletters, court system mail), so most cases are not FOI requests. Each case has `kind`: `request` (an FOI request or a
reply case under one) or `email` (a case that only holds an incoming email). `/requests` returns requests only unless
you ask for `kind=email` or `kind=all`. The inbox returns everything by default; pass `kind=request` to get only emails
on requests, and see `caseKind` on each email. An authority reply that was not linked to its request arrives as
`caseKind: email` (often with `documentType: החלטה או מענה`), so don't drop `email` items without looking at them.

## Authentication

A token is created by the Salesforce user it belongs to, in the app: **API ו-MCP → Instinct (טוקן htlb_)** (an admin can also
issue one for any user at `/bridge/admin`). Only `htlb_…` tokens work here; the app's own API tokens (from "יצירת טוקן API") do not.


Send the token on every request, in either header:

```
Authorization: Bearer htlb_...
X-API-Key: htlb_...
```

Missing, unknown or revoked token → `401`. Limit: 120 calls a minute per token → `429` with `Retry-After`.
All responses are UTF-8 JSON; text is mostly Hebrew. Dates are ISO 8601 (`2026-11-03` for dates,
`2026-11-03T08:15:00.000Z` for date-times, UTC).

## Endpoints (all `GET`)

### `/ping`
Connection test. Reads nothing from Salesforce.
`{ ok, user, label, canReadBodies, serverTime, hebrew }`

### `/me`
`{ user, label, canReadBodies }`

### `/requests?status=open&kind=request&q=&limit=50&offset=0`
The user's requests, newest first.
- `status`: `open` (default), `closed`, or `all`
- `kind`: `request` (default), `email` (cases that only hold an incoming email), or `all`
- `q`: optional search in the subject and the authority name; an exact case number or the authority's reference number also match
- `limit`: 1–100 (default 50), `offset`: 0–2000. Salesforce cannot page further: an `offset` above 2000 → `400`.
  Don't page through everything to find something: search with `q`, or use `/scheduled` and `/deadlines`.

`{ items: [Request] }`

### `/requests/{caseNumber}`
One request with its reply cases and all its emails (metadata only).
`Request` plus `{ parentCaseNumber, body, replies: [Request], emails: [Email] }`. A case number that does not exist or
belongs to another user → `404`.
- `body`: the text of the request (`{ text, truncated }`, up to 20,000 characters). Only for tokens allowed to read
  text (`canReadBodies`); otherwise the field is absent.

### `/requests/{caseNumber}/files`
The files of the request, its reply cases and their emails: Salesforce Files (once each, even when linked to both a
case and an email) and attachments of the emails, oldest first. Metadata only, for any token.
`{ caseNumber, items: [{ id, name, size, createdAt, caseNumber, emailId }] }`
- `caseNumber`: the case the file sits on (the request or one of its reply cases); `emailId`: the email it came with,
  or `null` for a file on the case itself. An email with `hasAttachments: true` has its files here.

### `/files/{id}`
The file itself (the bytes, with `Content-Type` and `Content-Disposition` carrying the file name), for an `id` from
`/files` above. Only for tokens allowed to read text (`canReadBodies`), otherwise `403`. At most 25MB (`400` above
that). A file that is not on one of the token user's own cases or emails → `404`.

### `/scheduled`
Requests created by a bulk schedule and not sent yet (status `מתוזמנת`), soonest send first, at most 200.
`{ items: [Request + { schedule, scheduleStatus }] }`
- `scheduledSend`: when it will be sent; `schedule`: the schedule's name; `scheduleStatus`: `פעיל` (will be sent),
  `מושהה` (paused: will not be sent until resumed), `ממתין לאישור` (waits for the sender's approval), `הסתיים`

### `/deadlines?days=7&overdue=30`
Open requests whose legal deadline (sections 7 and 13 of the FOI law) is within `days` days (0–60, default 7),
plus requests that passed their deadline in the last `overdue` days (0–365, default 30), soonest first.
`{ items: [Request] }`

### `/inbox?since=2026-11-03T06:00:00Z&kind=all`
Incoming emails that reached Salesforce after `since` (default: the last 24 hours; at most 30 days back), oldest first,
at most 200. For polling: store `next` and send it as `since` next time (URL-encode it).
`kind`: `all` (default), `request` (only emails on requests and their reply cases), or `email` (the rest).
`{ since, next, items: [Email] }`

### `/emails/{id}`
The text of one email (up to 20,000 characters). Only for tokens allowed to read text; otherwise `403`.
`Email` plus `{ text, truncated }`

## Objects

`Request`:
`{ caseNumber, kind, documentType, subject, authority, status, closed, authorityRef, requestDate, receiptDate, legalDeadline, daysLeft,
deadlineStatus, scheduledSend, createdAt, updatedAt, url }`
- `daysLeft`: days until `legalDeadline` (negative = overdue); `deadlineStatus`: one of `במועד`, `המועד מתקרב` (5 days or less), `חלף המועד`, `המידע נמסר`, `מתוזמנת` (not sent yet), `סגור`
- `kind`: `request` or `email` (see above); `documentType`: how the email router classified the case, when it did
  (`בקשה`, `אישור קבלה`, `ארכה 7ב`, `החלטה או מענה`, `מייל מערכת`, `אחר`, ...), else `null`
- `scheduledSend`: for a scheduled request (`status` = `מתוזמנת`), when it will be sent; otherwise `null`
- `url`: the request in Salesforce (needs a Salesforce login)

`Email`:
`{ id, direction (incoming|outgoing), date, receivedAt, from, to, cc, subject, hasAttachments, caseKind, documentType, caseNumber,
requestCaseNumber, requestSubject, authority, url }`
- `caseNumber` is the case the email is filed on; `requestCaseNumber` is the request it belongs to (the same, or its parent
  when the email is on a reply case)
- Attachments are not available through the API; open `url` in Salesforce.

## Errors
`{ error: "..." }` with `400` (bad parameter), `401`, `403`, `404`, `405` (not GET), `429`, or `502` (Salesforce
unavailable, safe to retry later: every endpoint is read-only).
