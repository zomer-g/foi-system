# FOI-zomerg

A fast Hebrew (RTL), mobile-first web app (installable PWA) over the **htl3** Salesforce org, where freedom-of-information
(FOI, חופש מידע) requests are managed as Cases. It replaces day-to-day work in Lightning: inbox, request view, replies from
templates, deadlines. Salesforce stays the system of record, the email engine (Email-to-Case) and the place for admin work.

- Live: https://foi-zomerg.xhostd.app (xhostd app `foi`, channel `prod`, template `app`, Node 22)
- One repository for the whole HTL FOI system (since 28.11.2026): this app, the HTL bridge API (`src/bridge`, was xhostd app
  `htl-bridge`), the commissioners sync (`src/sync`, was `foi-commissioners-sync`), every Salesforce project (`salesforce/*`), the
  Claude skills (`tools/claude-skills`) and the docs (`docs/`).
- Repos (branch `master`, push to both): GitHub https://github.com/zomer-g/foi-system (remote `origin`, **public**) and xhostd
  `git@git.xhostd.com:zomerg/foi.git` (remote `xhostd`, what deploys read). A push does NOT deploy (`follows_branch=false`).
  The history before 28.11.2026 is in the private GitHub repo zomer-g/FOI-zomerg (archive).
- **The repository is public.** No secrets, no real htl3 data (cases, mail, screenshots, exports, backups), and no
  personal addresses of other people in code, tests or docs: use placeholders. `.gitignore` keeps the data folders out;
  check `git status` before every commit.
- Salesforce: org htl3, `sf` CLI alias `htl` (user zomerg@gmail.com, System Administrator), https://htl3.my.salesforce.com
- The user writes Hebrew. Answer in Hebrew unless asked otherwise. Code comments are in English.

## Standing rules (from the user)

- **Placeholders in Salesforce metadata.** The repository is public, so the two mobile numbers in the letter templates and in
  `HtlBulkRequestBatch.HTL_PHONE` read `05X-XXXXXXX` (the octopus signature) and `05Y-YYYYYYY` (הצלחה) here, and the spam rule
  `HTL_Mail_Rule.Spam_Zernik` is not in git. The org has the real values: before deploying `salesforce/templates` or
  `salesforce/bulk-request`, retrieve those files from the org and deploy what you retrieved plus your change, never the
  placeholders.
- **Secrets go only into xhostd** (`set_secret` generate, or the console link the user pastes into). Never into chat, files or git.
- **No real email to an authority without explicit approval.** Test sends go to the user's own address.
- **Deploys need approval**: xhostd prod deploys and Salesforce deploys. Read-only queries are fine.
- Don't work with Gmail directly.
- Keep anonymous Apex and big queries light: htl3 has sent heap warnings.
- Before editing org metadata that other projects own (layouts, record types, apps, flexipages), **retrieve it first**.

## Architecture

Thin client, no copy of the data. Every Salesforce call runs as the signed-in user (their profile, permission sets, FLS,
sharing, and Salesforce's own audit fields). The server stores only sessions and an audit log.

| Path | What |
| --- | --- |
| `src/server.js` | node:http. `/login` → Salesforce authorize (PKCE), `/oauth/callback`, `/logout`, `/api/*`, static files, CSP |
| `src/sf.js` | per-user Salesforce client. Access tokens in memory; refresh token rotation under a per-session lock |
| `src/data.js` | all queries. Case describe cached per user; fields hidden by FLS are left out instead of failing (`pick`) |
| `src/db.js` | Postgres (`DATABASE_URL` from xhostd): `sessions`, `oauth_states`, `audit`. Without it (local dev) an in-memory PGlite |
| `src/push.js` | Web Push (VAPID from `VAPID_PRIVATE_KEY`, hashed to a P-256 key). Every 3 min, per subscribed user and with their own session: incoming email on their cases → one push per case (case number only); after 07:15 Israel, once a day: tasks opened today + due |
| `src/oauth.js` | OAuth 2.1 server for programs (MCP clients, API tokens): metadata, dynamic registration, consent page, PKCE codes, rotating refresh. Each grant = its own Salesforce sign-in through the same ECA and `/oauth/callback`; stored as a `sessions` row with kind `mcp`/`api` (id_hash = SHA-256 of the bearer token) |
| `src/mcp.js` | MCP server at `POST /mcp` (Streamable HTTP, stateless JSON): 39 tools over the same data functions; `send_email`, `outreach_send` and `odata_upload` need `confirmed: true`, which only records the request: the user approves it in the app (`src/approvals.js`, `#/approve/:id`, a push links there, 30 minutes, runs once with the web session) and `approval_status` reads the outcome. An MCP grant can't call those Apex actions on `/api/apex` directly; `outreach_options` / `find_authorities` / `outreach_preview` / `outreach_send` / `outreach_status` make a general outreach (not an FOI request, see below); `petition_runs` / `petition_run` read the saved petition builds (table `petition_runs`: stages, prompts, text, doc, status) for review; `petition_generate` / `petition_status` build one, `petition_revise` rebuilds from comments, `petition_edit` edits by paragraph number or text, `petition_finalize` numbers the annexes, `petition_annexes` lists or sets them (PDF link) |
| `src/approvals.js` | MCP actions that leave the org wait in table `mcp_approvals` for the user's click on `#/approve/:id` (`public/approve.js`); `GET/POST /api/approvals/:id`, the POST only from the browser |
| `src/actions.js` | read / snooze / done for alerts, shared by the app, notification buttons and MCP |
| `src/petition.js` | petition generator: context (authority, court, timeline, messages), FOI guide material with ids, Claude draft (structured JSON), citation check, jobs; a saved run's document (`petition_runs.doc`, status draft/final): save, edit, finalize, annexes, annex PDF |
| `src/petdoc.js` | the petition document as text: `**bold**` / `[[to fill in]]` markup, numbered body, edits by original paragraph number, `renumber` (annexes by first mention, references rewritten, `{נספח: title}` adds one) |
| `src/annexes.js` | the annex bundle PDF (pdf-lib + fontkit + bidi-js, David Libre in `assets/fonts`, OFL): list page with page numbers, a cover page per annex, then its documents (the request's PDFs, a mail with its PDF/image files, all correspondence not annexed on its own, a case file). fontkit reverses Hebrew, so Hebrew runs are drawn pre-reversed; brackets mirrored by hand |
| `src/pipeline.js` | the petition is built in 7 logged stages (chronology, claims, ss. 10-11 check, guide, relevance, legal drafting, ss. 10-11 application); each stage records status, AI or automation, model, time, prompt and output on the job, shown live as a build log; `src/llm.js` is the one call to Claude or Gemini |
| `src/cost.js` | tokens and cost of a petition build: `llm.js` reports each call's usage, every AI stage keeps its tokens and price (USD per million, thinking billed as output) in ₪; prices and the dollar rate are a setting on `#/admin/ai` (key `prices`) |
| `src/decisions.js` | the authority's decisions in a request family: decision mails, their PDF letters (unpdf), refusal sections |
| `src/courts.js` | locality → district court table over the free-text `Account.BillingStreet` (then the name, then the parent) |
| `src/template.js` | the petition document in the user's house style (cover, fixed paragraphs, remedies, affidavit, annexes); `src/settings.js` holds the petitioner's details |
| `src/ai.js` | AI provider keys and the drafting switch (admin page `#/admin/ai`, `public/admin.js`; settings keys `drafting` (off by default), `provider` (anthropic or gemini), `geminiModel` (default gemini-3.1-pro-preview; gemini-2.5-pro is closed to new keys)); Gemini is called by its REST API with the same schema |
| `src/guide.js` | client for the FOI guide MCP on z-g.co.il (`foi_list_sections`, `foi_examples_by_section`, `foi_guide_search`) with the shared token |
| `src/crypto.js` | AES-256-GCM for refresh tokens (`SESSION_KEY`), PKCE, ids |
| `public/help.js`, `help/` | "מדריך" (`#/help`, `#/help/<section>`, third nav item): every feature explained with screenshots. The screenshots show real htl3 data, so they are not in git: an admin uploads them on `#/admin/ai` ("צילומי המדריך", table `help_images`), and `/help-img/<name>.jpg` serves them only with a web session (locally from `help/`, gitignored). Retake them with playwright-core against the local dev session (mobile 390px, DPR 2, JPEG 70) when screens change |
| `public/` | the PWA, no build step (ES modules): `lib.js` (html escaping, api, formatting, sheets, link sheet), `app.js` (shell, router, generic workspace, case view, compose, search, authority/contact pages), `foi.js` (the FOI module), `pwa.js` (worker registration, update banner, install button, offline bar), `share.js` (share target picker), `app.css`, `manifest.webmanifest`, `offline.html`/`offline.js`, `screens/` (blurred store screenshots), `sw.js` (shell only, never data; bump `SHELL` when the file list changes; `test/pwa.test.js` fails if a public file is missing from it) |
| `src/bridge/` | HTL bridge: read-only REST API for Instinct at `/bridge/api/v1` (docs `docs/bridge-api.md`, served at `/bridge/docs`), token admin at `/bridge/admin`. Salesforce as the read-only integration user (`SF_RO_*`); tokens are HMACs keyed by `TOKEN_PEPPER`, valid a year (`expires_at`) and refused once their Salesforce user is inactive. Postgres schema `bridge` |
| `src/sync/` | commissioners sync: the gov.il commissioners file (https://www.gov.il/he/pages/list_of_authorities), loaded by hand at `/sync/admin` (upload the xlsx or paste its link; dry run → review/conflicts → live run, no schedule since 28.11.2026), into Account/Contact (`docs/commissioners-sync.md`), and `POST /sync/odata/upload` for Apex (`HtlOdataSend`). As the read-write integration user (`SF_RW_*`), `ODATA_API_KEY`. Postgres schema `sync` |
| `/skills` | public download page of the Claude skills, files from `tools/claude-skills/site` and `dist` |
| `salesforce/workspace` | Apex REST `HtlWorkspaceApi` + test, permission set `HTL_Workspace`; `eca/` External Client App `FOI_Zomerg` (metadata format) |
| `salesforce/<project>` | the org's other projects, one sfdx project each: `bulk-request`, `bulk-schedule`, `case-ui`, `case-export`, `account-ui`, `htl-process` (router, deadline job, odata upload), `mail-classify`, `templates`, `claude-action` (HtlFoiClaudeAction), `bridge`, `commissioners-sync` |

**Auth.** External Client App `FOI_Zomerg`: web-server flow, PKCE required, consumer secret required (also for refresh),
scopes `Api, RefreshToken`, refresh token rotation, policy AllSelfAuthorized, callbacks `https://foi-zomerg.xhostd.app/oauth/callback`
and `http://localhost:3000/oauth/callback`. Cookie `__Host-foi` (random id, only its SHA-256 stored). Writes need header
`X-FOI: 1` (CSRF). Sessions expire after 30 idle days. xhostd's Google SSO is not used for this app.

**Apex REST** `POST /services/apexrest/htl/workspace` `{action, caseId, ...}` (`HtlWorkspaceApi`, `with sharing`):
`panel` (templates offered + sender), `render` (template rendered on the root request, recipients, template files, missing
fields), `send` (SingleEmailMessage on the ROOT request: setWhatId, saveAsActivity, setEntityAttachments, BCC, org-wide
address when verified, undoes the platform's Status→Pending flip), `linkContext` / `linkFind` / `link` (HtlManualLink), `export` (HtlCaseExportService: header, messages, Markdown; the app
uses it for the Markdown download and MCP `export_correspondence`; its messages carry no bodies), `odataLoad` / `odataSend` / `odataPrepare` + `odataUpload` (HtlOdataSend: מידע לעם by
email or by the upload API through `/sync/odata/upload`; prepare and upload are separate calls because a callout can't follow a write).
It wraps existing org code: `HtlRequestTemplatesController.panel/render`, `HtlManualLink`, `HtlBulkRequestController.canSend/
isHtlSender/orgWideId/sendersText`. Non-admins need permission set `HTL_Workspace` (assigned to the octopus user and the two
mailbox users of the org). Note: `AuraHandledException.getMessage()` returns only "Script-thrown exception"
unless the thrower called `setMessage` (the bulk and schedule controllers do), so check common errors yourself before calling
Aura-style methods that don't.

New requests (no caseId) wrap the bulk engine, where one authority is a bulk of one (the org's own "new request" from an
authority page works the same way), and bulk schedules: `newContext`, `authorities`, `authority`, `bulkPreview`
(`previewOf`), `bulkSend` (`submit`; `req.testAddress` = one mail for the first authority, and it does open that one Case),
`schedules`, `schedule`, `scheduleSave`, `schedulePause`, `scheduleDryRun`, `scheduleRunNow`. A request "later" from the app
is a one-off schedule (`חד פעמי`, `רשימה קבועה`). The server whitelists actions and checks every id (`data.apex`).

**General outreach** (built 9.11.2026; not an FOI request: a meeting request, a note to public inquiries, to one authority or to
many): `contactRoles`, `outreachPreview`, `outreachSend` → `HtlOutreach` / `HtlOutreachBatch` (in `HTLulk-request`). One Case
per authority, record type `generalRT`, Status `New`, `HTL_Email_Type__c` = `פנייה יזומה` (the router skips such cases: no
linking, no record type change), no `Request_d__c` (the deadline formula still fills in, but every deadline list requires a request
record type). Recipients by `req.recipientRole` = a value of `Contact.HTL_Contact_Role__c`, `all`, or empty = the commissioner
(`HtlContactRoles.forAccounts`). The progress record is `HTL_Bulk_Request__c` with `Kind__c = general`, `Recipient_Role__c`.
New classes on purpose: the bulk classes (`HtlBulkRequestController/Batch/Recipients`) can't be deployed while bulk schedule
jobs are pending. `HtlEmailRouter` deploys only with the daily deadline job paused: abort `HTL deadline check (daily 07:00)`,
deploy, then `System.schedule('HTL deadline check (daily 07:00)', '0 0 7 * * ?', new HtlDeadlineJob())`.

**Contact roles** (`Contact.HTL_Contact_Role__c`, permission set `HTL_Contact_Role`, assigned to every human user): ממונה על
חופש המידע, פניות ציבור, יחידה מקצועית, דוברות, אחר. A contact in a role other than the commissioner is set to
`FoiCommissioner__c = true` by `HtlContactRoleTrigger`, so FOI requests never go to it, the commissioner sync leaves it
alone and the mail classifier doesn't treat its mail as a commissioner's. **Current vs former** (1.12.2026): every
commissioner has a role. The current one is `ממונה על חופש המידע`. A replaced one is `ממונה לשעבר`, with
`HTL_Commissioner_Until__c` (date) and `HTL_Replaced_By__c` (lookup to the new Contact); it stays on the Account and its
Cases, and is never a recipient. The sync sets these on "replace" (`retireFields` in `src/sync/plan.js`).
`data.isCommissioner` / `isFormerCommissioner` hold the rule for older contacts with no role (title "ממונה" and the
checkbox). The 28.11 sync left 194 authorities with both; backfilled 1.12.2026 (backup `HTL/backups/commissioners-2026-12-01, outside the repo`). Examples: פניות ציבור under המרכז למיפוי ישראל
(service@mapi.gov.il), יחידה מקצועית = היחידה הממשלתית לחופש המידע under משרד המשפטים (foiu@justice.gov.il).

**Env for `src/bridge` and `src/sync`** (moved from their old xhostd apps, 28.11.2026): `SF_LOGIN_URL`, `SF_API_VERSION` (plain),
`SF_RO_CLIENT_ID`, `SF_RO_CLIENT_SECRET` (secrets, the read-only integration user's ECA), `SF_RW_CLIENT_ID`, `SF_RW_CLIENT_SECRET`
(secrets, read-write integration user), `ODATA_API_KEY` (secret, מידע לעם), `TOKEN_PEPPER` (generated secret; rotating it voids
every bridge token). Optional: `ODATA_URL`, `SYNC_MIN_ROWS`. Both admin areas use this app's
sign-in and `ADMIN_USERNAMES`, not xhostd SSO. `OUR_ADDRESSES` (plain): the org's personal Gmail mailboxes, comma-separated, that `petition.ours()` treats as ours (kept out of the public code).

**Env on xhostd app `foi`:** `SF_CLIENT_ID` (plain), `NODE_ENV=production`, `SESSION_KEY` (generated secret; rotating it signs
everyone out and makes saved petition runs unreadable), `SF_CLIENT_SECRET` (secret, from Setup → External Client App Manager → FOI-zomerg → Consumer Key and Secret).
`VAPID_PRIVATE_KEY` (generated secret; rotating it invalidates every phone subscription). `FOI_GUIDE_TOKEN` (generated secret,
5.11.2026; the same value sits in xhostd app `z-g-website` as `FOI_GUIDE_SHARED_TOKENS=foi-zomerg=<token>`). `OAUTH_REDIRECT_HOSTS` (plain, optional, comma-separated): hosts besides claude.ai / claude.com / localhost that an MCP client may register as its OAuth redirect (registration is open, so the list is what stops a phishing client). `ADMIN_USERNAMES` (plain, optional;
Salesforce usernames that see "ניהול"; default zomerg@gmail.com). AI provider keys are not env: an admin enters them on
`#/admin/ai` (Anthropic, OpenAI, Gemini), stored AES-GCM with `SESSION_KEY` in table `ai_keys` (rotating SESSION_KEY loses them). Env is read at deploy time: after changing a value, redeploy.

## Commands

```bash
npm install
npm test                                   # node --test (queries, whitelists, alerts, OAuth, MCP, courts, petition)
node src/server.js                         # local, port 3000, PGlite
```

Local dev against htl3 without OAuth: set `DEV_SF_ACCESS_TOKEN` and `DEV_SF_INSTANCE`, open `http://localhost:3000/dev-login`
(localhost only; disabled when `NODE_ENV=production`; a dev session never marks email read and cannot refresh). The sf CLI
masks its token in `sf org display`; read it in memory with `@salesforce/core` from the CLI's install:
`require(process.env.APPDATA + '/npm/node_modules/@salesforce/cli/node_modules/@salesforce/core').AuthInfo.create({username:'zomerg@gmail.com'})` → `getFields(true).accessToken`. Never print it.

Deploy (after approval): `git push xhostd master`, then xhostd MCP `deploy(app_name="foi", channel="prod", ref="master")`, read
`get_logs(source="deploy")`. Smoke test: `/healthz` 200, `/api/me` 401 when signed out, `/dev-login` 404 in prod, `/login`
redirects to htl3 with the https callback.

Salesforce (run from the project's folder, where its `sfdx-project.json` is; add `--dry-run` to validate without deploying):
```bash
cd salesforce/workspace
sf project deploy start -o htl -d force-app --test-level RunSpecifiedTests --tests HtlWorkspaceApiTest
sf project deploy start -o htl --metadata-dir eca
```
In Git Bash, `export MSYS_NO_PATHCONV=1` before `sf api request rest "/services/..."` (otherwise the path is mangled).
`list` is a reserved word in Apex (can't be a method name).

## The org (htl3), as of 3.11.2026

- Enterprise Edition, created 2022. 10 Salesforce licenses (6 used), 5 Salesforce Integration (2 used). API limit 110,000
  calls / 24h (about 2,000 used). SingleEmail 5,000/day. Org time zone Europe/Dublin, locale en_US (the app converts to
  Asia/Jerusalem itself). About 37,900 Cases, ~600 new Cases and ~660 emails a month.
- **Case OWD = Private.** Account OWD Edit, Contact controlled by parent. Login-As is disabled.

### Users

| User | Username | Profile | Role in the process |
| --- | --- | --- | --- |
| Gai Zomer | zomerg@gmail.com | System Administrator | admin; sender (From @gmail.com: DMARC risk) |
| הצלחה - לקידום חברה הוגנת | foi@htl.org.il | System Administrator | "HTL user": הצלחה's requests, Email-to-Case owner of foi@ mail |
| גיא זומר | zomer@octopus.org.il | Standard User | "octopus": personal requests of התמנון; sender (DKIM active on octopus.org.il) |
| תולעת המשפט | (a Gmail mailbox) | Marketing User | court-ruling removal requests (Tolaat) |
| מעקב חופש המידע | (a Gmail mailbox) | Solution Manager | FOI tracking mailbox |
| one more user | | Standard User | never logged in |
| HTL API Read Only / Read Write | htl-api-readonly@ / htl-api-readwrite@htl.integration | API only | `src/bridge` (Instinct), `src/sync` |

**Senders** (`HtlBulkRequestController.SENDERS`): foi@htl.org.il, zomer@octopus.org.il, zomerg@gmail.com (added 3.11.2026 at
the user's request). Only they can send from the app, bulk sends, schedules or Claude. `isHtlSender()` = the user's email is
htl.org.il → the HTL process; otherwise a personal request. Org-wide address `foi@htl.org.il` exists but is **not verified**
(the user decided it isn't needed); until verified, HTL mail goes From the user's own address (the same foi@).

### Case model

- Record types: `HTL_Request` (בקשת מידע - הצלחה), `requestRT` (בקשת מידע, personal/octopus), `AppealRT` (עתירה),
  `TollatRT` (תולעת המשפט), `generalRT` (פנייה כללית). About 3,300 old Cases have no record type.
- **Request family:** the request is the root Case (ParentId null). An authority's reply arrives by Email-to-Case as a NEW Case and
  the router links it as a child (`ParentId`, `HTL_Link_Method__c`, `HTL_Email_Type__c`, Status `קושר לבקשה`). Grandchildren
  exist. Replies are NOT threaded by email headers, so the app shows the whole family (root + children + grandchildren).
- Grouping of bulk sends uses `HTL_Bulk_Request__c` (lookup), never ParentId (the router treats ParentId as "linked reply").
- Key fields: `Request_d__c` (request date), `Receipt_d__c`, `Authority_Ref__c` (the authority's reference no.), `EB_d__c`
  (7ב extension), `EC_d__c` (7ג), `ETA_d__c` (13א third-party notice), `ETC_d__c` (13ב rejection), `HTL_3P_Accepted_d__c`
  (admin-only FLS, no history), `Approve_d__c`, `HTL_Legal_Deadline__c` (formula), `HTL_Days_Left__c`, `HTL_Deadline_Status__c`
  (חלף / מתקרב / במועד / מתוזמנת; "" for non-FOI categories), `HTL_Email_Type__c` (document type of a reply), `HTL_Mail_Category__c`
  (FOI / Inquiry / Confidentiality_Notice / Spam), `HTL_Bulk_Request__c`, `HTL_Bulk_Schedule__c`, `HTL_Scheduled_Send__c`,
  `HTL_Period__c`, `Subject_R__c`, `Detail_R__c`, `Description` (request text), `HTL_Authority_Name__c` / `HTL_Commissioner_Name__c`
  (formulas for templates), `odata_link__c` (dataset link, "מידע לעם"), `HTL_Odata_Dataset__c`, `close_reason__c`. Case has 153
  fields, 120 custom, most empty legacy ones.
- Statuses: HTL process includes נשלחה, צד שלישי - סעיף 13, קושר לבקשה, מתוזמנת. requestRT process (labels): טיוטה (default for
  manual Cases), מתוזמנת, הוגש (= API value `New`), אושר, ארכה (= `Pending`), מיצוי, Closed (label סגור), Merged, קושר לבקשה.
  BusinessProcess metadata uses value LABELS. Legacy inactive סגור/פתוח exist on old records.
- Authorities are Accounts (Type = authority kind; 5,522 junk "The Octopus RA" from a 2022 import, plus ~1,030 "ועד מקומי X"
  under their regional council via ParentId). Commissioner = Contact whose Title contains "ממונה" and `FoiCommissioner__c = false`
  (the checkbox means "NOT a commissioner"). Bank details for fees: `Account.FOI_Bank_Details__c` (falls back to the parent's).

### Automations (what runs by itself)

| Piece | What it does |
| --- | --- |
| Email-to-Case | addresses like foi@htl.org.il, odatasup, the Tolaat mailbox open a Case per incoming mail. Owner = the receiving mailbox's user |
| `HtlEmailMessageTrigger` → `HtlEmailRouter` | links replies to requests (reference numbers, subject, sender domain), sets `HTL_Email_Type__c`, request dates and status by the same rules as manual linking (`applyToRequest` / `applyToZomerRequest`) |
| `HtlMailClassifier` | octopus-owned incoming root Cases → category by Custom Metadata `HTL_Mail_Rule__mdt` (Sort_Order, first match wins). Inquiry → generalRT open; Confidentiality_Notice → TollatRT closed; Spam → closed |
| `HtlQuietMailTrigger` → `HtlQuietMail` | (2.12.2026) the courts' "שינוי רמת החסיון" notices (`@court.gov.il`, hundreds a month, each arrives in two mailboxes) in mailboxes the router doesn't handle (תולעת המשפט): the Case that mail opened → Confidentiality_Notice, TollatRT, closed (Status in a Queueable, like the router). `HtlQuietMailBatch(dryRun)` reclassifies saved ones. Separate trigger, so no deadline-job pause |
| `HtlDeadlineJob` | daily 07:00 deadline check. **Deploying HtlEmailRouter/HtlMailClassifier needs this job aborted and rescheduled** (`htl-process/schedule-deadline-job.apex`) |
| Flow `HTL_Case_Draft_Only_Manual` | manual requestRT Case starts as טיוטה; E2C / bulk Cases start as New |
| Flow `HTL_Draft_Submitted_On_Email` | an outgoing email to the Case's ContactEmail moves טיוטה → New |
| Flow `Essentials_Email_Processing` (v4) | old Essentials automation: outgoing email → Pending (skipped for requestRT); incoming email reopens Pending/Closed |
| Platform quirk | any outgoing email from a Case flips Status to Pending; every send path restores the previous status |
| Bulk request (`HtlBulkRequestController`, `HtlBulkRequestBatch`) | one Case per authority + email; `submit()` / `previewOf()` are the non-Aura entry points; `compose()` / `toPlain()` build the mail; `resign()` swaps הצלחה's signature for a non-HTL sender (הצלחה templates only) |
| Bulk schedules (`HTL_Bulk_Schedule__c`, `HtlBulkScheduleJob` → `HtlBulkScheduleRunner`) | runs as the schedule's owner; one-off job per run + a daily 08:00 job per user; creates מתוזמנת Cases ahead of time. **Never deploy HtlBulkScheduleJob** (jobs pending); deploy only changed classes |
| `HtlFoiClaudeAction` | invocable action for the claude.ai Salesforce connector (`/actions/custom/apex/...`; connector blocks apexrest): templates, preview, send, follow-ups, status, with a preview token |
| `HtlOdataSend` / LWC upload | uploads a request's data to odata.org.il ("מידע לעם"), writes `odata_link__c` |
| `HtlCaseExportService` | correspondence export: printable HTML (server PDF engine can't do Hebrew) and Markdown |
| External services | in this app since 28.11.2026: `src/bridge` (read-only API for Instinct via the read-only integration user), `src/sync` (the gov.il commissioners file, loaded by hand, into Account/Contact) |

### Templates and senders

- Lightning templates, Case-related, folder per sender: `HTL_FOI_Requests` "בקשות חופש מידע - הצלחה" (9: `01`–`09`) for foi@,
  `HTL_FOI_Octopus` "בקשות חופש מידע - התמנון" (3: HTL_OCT_01/08/09) for octopus; zomerg sees both
  (`HtlBulkRequestController.FOLDERS_BY_USER`, single source). The Case page picks the folder by **Case owner**.
- Before the request is sent all templates are offered; after it (outgoing email, Request_d__c, or a linked reply) only
  follow-ups (`*_Reminder` = 08 תזכורת, `*_PrePetition` = 09 התראה לפני עתירה).
- Templates may read only Case fields (no cross-object merge fields), hence the formula fields. Templates 01–07 of הצלחה have 3
  attached documents (ניהול תקין, ייפוי כח, שינוי שם) that `renderStoredEmailTemplate` does not attach: the app attaches them.
- BCC: HTL sender → foi@htl.org.il (comes back via Email-to-Case); anyone else → their own address.
- Deliverability: octopus.org.il has SPF, DMARC and active DKIM. htl.org.il has no SPF/DMARC/DKIM. From @gmail.com fails DMARC
  (1 of 4 bounced in test BR-0002).
- The `emailSimple` standard action supports `emailTemplateId`, `attachmentId(Collection)`, `logEmailOnSend`, org-wide sender and
  threading tokens; the app uses Apex instead for BCC and status handling.

### Legal deadline model (approved 30.10.2026; `HTL_Legal_Deadline__c`)

Calendar days. Section 7: request date + 30; 7ב extension +30 (60); 7ג +60 (120). Section 13: the clock stops from the 13א
third-party notice and resumes on acceptance of the objection, or 45 days after a 13ב rejection (petition period); the deadline
moves by the days actually stopped; with no decision yet, assume 21; a notice sent after the deadline passed doesn't revive it.
After a decision to disclose: 15 days (7ד), not before the 13ב + 45 period ends. Full model and examples:
`C:\Users\zomer\CLAUDE CODE\HTL\htl-process\מודל-מועדים.md`.

The formula also fills in on spam, notices and unlinked replies (it falls back to the Case's own date), so the app's deadline
list keeps only real requests: request record type, `Request_d__c` set, category null or FOI.

## Tasks and notifications (built 5.11.2026)

Nav order (user's request, 5.11.2026): חופש מידע first, then פניות; the app opens on `#/foi/alerts`. Each workspace has an
"התראות" tab (`#/foi/alerts`, `#/alerts`) and its nav badge counts it: my open tasks due by today + my unread incoming email on
open cases, split by `data.workspaceOf` (request record type, a linked reply, or category FOI → חופש מידע). Email: "סמן כנקרא"
(EmailMessage Status=1) or snooze (1 h / 3 h / tomorrow 08:00, kept in table `snoozes`, re-pushed when it ends). Task: "בוצע"
(Status=Completed) or snooze (ActivityDate). "לשלוח בקשה לאישור קבלה" opens the composer with template 10
(`#/case/<id>?compose=receipt`), "חלף המועד" the 08 reminder / 09 pre-petition. `#/tasks` lists all my open Tasks (no
"Email: …" logs). Cached 60 s (`/api/alerts`); actions go through `POST /api/alerts/act`.

**Quiet mail "עדכונים" (2.12.2026).** Mail on a Case of category `Confidentiality_Notice` (`data.QUIET`) is kept in Salesforce
but never in the inbox's default view, the alerts, the unread badge or push (`newMail`); the MCP `inbox`/`alerts` tools follow.
The inbox chip "עדכונים" lists it, with a "כל התיבות" scope (most copies sit in the תולעת המשפט mailbox).

Request reminders (built 15.11.2026, `data.requestReminders`): worked out from the record on every alerts load, only on the
user's own requests (OwnerId; an admin would otherwise get both הצלחה's and התמנון's): **receipt** = request
date 14+ days ago, no Receipt_d__c, no linked reply, no incoming mail from anyone but us, until the legal deadline (template 10);
**deadline** = HTL_Legal_Deadline__c today or tomorrow (template 08; id carries the date, so an extension alerts again). Done /
snooze = rows in `snoozes` (`rr:<case>`, `dl:<case>:<date>`); pushed in the morning summary.

Push (opt-in per device, under each alerts tab; verified on the user's phone 5.11.2026): every notification has two buttons
(Chrome's limit) that the service worker posts to `/api/alerts/act`: email → read / snooze 1 h; task → done / tomorrow, and a
tap on a follow-up task opens its template. Mornings: one push per task due today (≤ 5), else a summary.

## Petition generator (built 5.11.2026, branch claude/petition-generator)

`#/foi/petition` (tab "עתירה": overdue requests) and "מחולל עתירה" on a request → `#/petition/:caseId`. The form picks the
kind (no answer / refusal / partial, guessed from a linked "החלטה או מענה" reply or Approve_d__c), the refusal grounds
(`src/decisions.js`: the authority's decision mails, i.e. its own mail with "החלטה" in the subject or mail on a reply
Case typed "החלטה או מענה", kept to the request's reference number; their PDF letters are read with `unpdf` as the user and
"סעיף 9(ב)(4)" is picked out; the decision date is the last decision with a letter, since Approve_d__c can be the date old
mail was forwarded in; the export's messages carry no body, so bodies come from its Markdown), the authority (old requests went
to many authorities in one mail: the app lists them from the recipients' Contacts and keeps only that authority's replies)
and the court. Direction of a message is judged by the sender (our BCC copy comes back as "incoming").
Court: `courts.js` finds the locality in `BillingStreet` (the commissioners list's mailing address; BillingCity is empty);
Judea and Samaria → Jerusalem (confirmed by the user), border towns and national bodies without an address are flagged "to verify".
Draft (`POST /api/case/:id/petition` → job, `GET /api/petition/:job`): guide material numbered E1/R1; Claude
(`claude-opus-5-5`, adaptive thinking, effort high, JSON schema, `fallbacks: "default"`) would write facts and the application
and refer to rulings only by id; **off unless an admin turns it on** at `#/admin/ai`: the draft is the record's facts
and the guide's tests as they are, with the application left to fill in; the app renders the citations verbatim from the guide and flags any other citation-shaped
text. Output: an editable RTL document, print/PDF, or Word (.doc HTML). Nothing is filed or sent.
Saved runs (`petition_runs`: stages, text and doc AES-GCM with `SESSION_KEY`; drafts and unfinished builds kept 180 days from their last change, final ones two years, `petition.cleanup` daily) open at `#/petition-run/:id` (also from MCP): edit in place and save, revise by comments, mark final (annexes
numbered by first mention, every "נספח X'" rewritten, `{נספח: title}` in the text adds an annex), then the annex card: title
and source per annex (mail or file from the case, a new upload), and the annex PDF. Routes `/api/petition-runs/:id` (GET,
`/doc` PUT, `/edit`, `/final`, `/annexes` PUT, `/annexes.pdf`, `/revise`). The document follows the user's
own petitions (`src/template.js`, learned from 7 of them on 5.11.2026; notes in the side-session notes folder, corpus-A/B/C.md):
cover page, "עתירה מנהלית / על פי חוק חופש המידע", fixed opening, הצדדים → החלק העובדתי → הטענות המשפטיות → סוף דבר, costs
in fixed wording, affidavit, annex list; no "צו על תנאי". The petitioner's details, court fee and costs are settings on
`#/admin/ai` (table `settings`), not code.

## API and MCP (built 5.11.2026)

`#/connect` ("API ו-MCP" in the header): the MCP URL (`<origin>/mcp`) for claude.ai (Connectors → Add custom connector) or
Claude Code (`claude mcp add --transport http foi <url>`), "create API token" (`/login?kind=api` → Salesforce → a one-time page
with the token), and the list of active grants with revoke (also revokes the Salesforce refresh token). Bearer tokens work on
every `/api/*` route (no X-FOI needed) and on `/mcp`; cookies never reach them. Locally: `/dev-login?kind=api` gives a dev token.
The consent POST checks Origin/Sec-Fetch-Site (otherwise a cross-site form could mint a token silently).

**PWA (22.11.2026).** Installable (Chrome reports no installability errors). Manifest: `id` /, Hebrew name, `dir` rtl,
colors from `app.css`, any + maskable icons at 192/512, `apple-touch-icon.png` (180, opaque), screenshots in `public/screens/`
(real screens with every list and the user name blurred at 7px before capture, since they are public; retake with playwright
when screens change and keep the blur), four shortcuts (התראות, בקשה חדשה, בקשות קיימות, חיפוש), `launch_handler`
navigate-existing. Install: the "התקנה" button in the header (and on `#/help/install`) uses `beforeinstallprompt`; on iOS it
opens a sheet with Share → הוספה למסך הבית; hidden when running standalone or when the browser offers nothing. Updates: a new
worker waits; the page shows "גרסה חדשה זמינה · רענון", which posts `skipWaiting` and reloads on `controllerchange` (the worker
skips waiting by itself only on first install or when an open page predates v17, which has no banner). Offline: navigations
with no network get `offline.html` (it returns on `online`); in the app an offline bar, `api()` says "אין חיבור" instead of
"Failed to fetch", and a failed `/api/me` that is not a 401 shows a retry note instead of the login page. Still nothing from
Salesforce is cached. **Share target** (Android, installed app): `share_target` POSTs multipart to `/share`; `sw.js` reads it,
checks `/api/me` (401 → `#/share?signin=1`, the share is dropped: the Salesforce sign-in leaves the app), and holds the files
in the worker's memory only (never Cache Storage/IndexedDB) for up to 3 minutes under `waitUntil`, then redirects to
`#/share?id=…`. The page takes them by `postMessage`, the user picks a case (my open requests, or search) and confirms, and
each file goes through the composer's `POST /api/case/:id/upload` with the cookie and `X-FOI`; shared text/link becomes a .txt
(checkbox). CSRF: the worker refuses a `/share` POST whose referrer is another site, and an accepted share still only opens the
picker, so nothing is written without the user's own pick and click; without a worker the POST reaches `server.js`, which
drops the body unread and redirects to `#/share?nosw=1`. Limits: 10 files, 15MB each (the upload limit).

**Case tabs and draft files (22.11.2026).** `public/opentabs.js`: every opened case gets a tab under the header
(ids and case numbers in sessionStorage, subjects in memory, max 12); × closes one (the active one moves to its neighbour,
the last returns to `#/foi/requests`), "סגירת הכל". Inside a case the "חופש מידע" nav links to `#/foi/requests` instead of
the alerts. Draft card and composer: "צירוף קבצים" / "צירוף אישור תשלום" (`fileButtons` / `bindFileButtons` in `app.js`,
upload to the root, the payment file named "אישור תשלום אגרה" + its extension; "שליחת הבקשה" checks every file on it).

**Receipt confirmations (23.11.2026).** An authority's reply often threads (by Salesforce's own In-Reply-To) onto our BCC
copy's child Case (typed "בקשה", `bcc-copy`) as an extra EmailMessage, so the router, which works on new Cases, never sees it
and Receipt_d__c stays empty (request 38150). `data.isReceipt` reads the authority's own words above any quoted mail;
`caseDetail` marks the family's authority mails (`authority`, `receipt`, at most 10 bodies read), `cases(kind=foi)` adds
`receipt` = yes / found / reply / no per row (≤ 30 bodies a page) and filters `receipt=yes|no`. The app shows them in the
chronology, a "רישום אישור הקבלה" button (sets the root's Receipt_d__c to the mail's Israel day), list tags and a filter.

**PDF export (19.11.2026).** Browser print views, "Save as PDF" (correct Hebrew RTL, works on a phone), fed by
`GET /api/case/:id/correspondence` (`data.correspondence`: the family's EmailMessages with HtmlBody/TextBody, oldest first,
max 100, files per mail by name, direction by sender via `fromUs`): `#/print/:id/request` = the request alone (the root's
first mail of ours, else its Description: an unsent draft or a request sent outside Salesforce), `#/print/:id` = the whole
correspondence, `#/print/:id/mail/:emailId` = one message (a "PDF" button on each opened mail). HTML is `sanitize`d and printed
inline (not in a frame) so long mails break across pages; images in bodies are dropped.

Composer templates: the panel's suggestions for the stage first, then "כל התבניות" (every active Case template the user sees,
`/api/templates`; 14 today in two folders). Request page: PDF (print view), Markdown (download), מידע לעם (sheet: files, message
as PDF, API upload private/public with notes, or email).

## What the app does now (MVP, live 3.11.2026)

Inbox (incoming email on my Cases; unread / all; by category; badge with unread count, polled every 60 s) · requests list with
search (subject, authority, case number, reference) · deadlines (overdue / this week / next two weeks, plus scheduled) · request
view (header, status and deadline chips, the family's emails with sandboxed HTML bodies, files, details, the family list,
"open in Salesforce") · compose: new mail from a template / reply / forward, files from the case or the template or a new upload,
BCC, a confirmation step before sending · link a reply to its request · edit the request's dates, status and fields
(whitelist `EDITABLE` in `src/data.js`, picklists per record type from the UI API). Opening an incoming email marks it read.

Verified: real Salesforce sign-in works (3.11.2026). Not yet verified: a real send from the app (first one to the user's own
address), sign-in by the other users.

**Layout since 3.11.2026 (the user's spec): two workspaces plus search in each.**
- **פניות** (generic, `#/inbox`, `#/cases`, `#/search`): incoming mail, every case of every record type (chips per type), search
  over Cases, Accounts and Contacts (SOSL, plus an exact case-number lookup).
- **חופש מידע** (`#/foi/...`), three sections and a scoped search:
  1. **בקשה חדשה** (`#/foi/new`): to one authority from the Salesforce templates (now or at a set time), bulk (authority types
     + name filter, preview, test send to me, send, live progress at `#/foi/bulk/:id`), and schedules (list, detail with dry
     run / pause / approve-and-run, create and edit).
  2. **בקשות קיימות** (`#/foi/requests`): list or by deadline; the request view shows a stages timeline (dates 7/7ב/7ג/13א/13ב,
     decision, linked replies by document type, the legal deadline), all non-empty fields, the family, mail and files.
  3. **קליטה** (`#/foi/intake`): open root request Cases the router typed as a reply but could not link, or the classifier marked
     FOI (the same rule as list view `HTL_Unlinked_Replies`), with a link-to-request action; badge with the count.
- Authority pages (`#/account/:id`): commissioners first, fee bank details with copy (falls back to the parent), contacts, child
  authorities, requests and other cases, "new request to this authority". Contact pages (`#/contact/:id`).

## Features still to bring in (roughly by value)

1. ~~Bulk request~~, ~~bulk schedules~~, ~~authority and commissioner pages~~: in the app since 3.11.2026 (needs the Apex deploy).
   Still missing there: `HtlScheduledCaseController.preview/testSend` for a single "מתוזמנת" Case, removing a schedule, "pause all".
4. **Triage of non-FOI mail**: quick actions in the inbox to close as spam, mark confidentiality notice, move to inquiry, or
   reclassify (`HTL_Mail_Category__c` + the record type and close reason the classifier would set).
5. **Close / change status** quick actions with the right close reasons; mark the information as received.
6. **Export** of a request's correspondence (Markdown and printable HTML) and **"מידע לעם"**: upload to odata.org.il and the
   dataset link button.
7. **Reports**: run the few used reports (`/analytics/reports/{id}`), plus app-native stats (requests by authority, overdue).
8. **Near-real-time inbox**: a Platform Event from `HtlEmailMessageTrigger` + Pub/Sub API in a background process, pushed to
   the browser by SSE; Web Push notifications for new authority replies and deadlines.
9. Search across email bodies (SOSL `/search`), attachment previews (PDF/images inline), a share target (share a file from
   the phone into a request), offline read of recently opened requests (only if the user accepts storing data on the device).
10. An admin page behind xhostd Google SSO (`ADMIN_EMAILS`): the `audit` table, active sessions, sign everyone out.
11. Renaming the Apex class `HtlWorkspaceApi` and the permission set `HTL_Workspace` if the user wants no "Htl" in the project
    (needs a new class, reassigning the permission set, deleting the old).

## Related notes

Every project that was under `C:\Users\zomer\CLAUDE CODE\HTL\` now lives in this repository (`salesforce/*`, `src/bridge`,
`src/sync`, `tools/claude-skills`, `docs/`). The folders there keep only local data that must not be published (backups,
exports, screenshots, coverage). Shared notes from the earlier sessions:
`C:\Users\zomer\AppData\Local\Claude-Data\claude_pzs8sxrjxfjjc\side-session-notes\local_6d153852-cd13-4f22-9a57-723fdcd5a1eb\`.
The feasibility report (Hebrew, Claude Doc): https://claude.ai/artifact/7Ew275JUzSZ9miQk9s4H4B

Known org issues worth knowing: the "New case email notification" loop (Salesforce notifications to foi@ open new Cases);
`HtlEmailRouterTest` had date-shift failures; RunLocalTests can be blocked by other projects' tests (use RunSpecifiedTests);
a quick deploy is invalidated by any other deploy in between.
