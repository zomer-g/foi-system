# FOI-zomerg: the HTL freedom-of-information system

Everything around the freedom-of-information (חופש מידע) requests that the NGO הצלחה – לקידום חברה הוגנת and התמנון
manage in Salesforce (org htl3): a web app, two small services that run inside it, and the Salesforce metadata itself.

| Folder | What |
| --- | --- |
| `src/`, `public/` | **FOI-zomerg**, a fast Hebrew (RTL), mobile-first web app (installable PWA) over Salesforce: inbox, requests, deadlines, replies from templates, bulk and scheduled requests, a petition generator, an MCP server and API tokens. Users sign in with their own Salesforce account; every read and write runs as them. |
| `src/bridge/` | **HTL bridge**: a read-only REST API over the requests, for assistants such as Instinct (`/bridge/api/v1`, see [docs/bridge-api.md](docs/bridge-api.md)). One token = one Salesforce user's cases. |
| `src/sync/` | **Commissioners sync**: pulls the official list of FOI commissioners from data.gov.il every month and reconciles it with the authorities in Salesforce; also the upload endpoint to odata.org.il (מידע לעם). See [docs/commissioners-sync.md](docs/commissioners-sync.md). |
| `salesforce/` | The org's metadata, one sfdx project per area: `workspace` (Apex REST for the app), `bulk-request`, `bulk-schedule`, `case-ui`, `case-export`, `account-ui`, `htl-process` (email router, legal deadlines), `mail-classify`, `templates`, `claude-action`, `bridge`, `commissioners-sync`. |
| `tools/claude-skills/` | Claude skills for writing FOI requests, downloadable at `/skills`. |
| `docs/` | User and admin guides (Hebrew). |

It runs on [xhostd](https://xhostd.com) as one Node 22 service with one Postgres database (the bridge and the sync keep
their tables in their own schemas).

## Run locally

```bash
npm install
npm test
node src/server.js          # http://localhost:3000, in-memory PGlite instead of Postgres
```

`DEV_SF_ACCESS_TOKEN` + `DEV_SF_INSTANCE` enable `/dev-login` on localhost only.

## Configuration

All configuration is environment variables set on the host; nothing secret is in this repository.

| Key | What |
| --- | --- |
| `SF_CLIENT_ID`, `SF_CLIENT_SECRET` | the app's Salesforce External Client App (web-server flow + PKCE) |
| `SESSION_KEY` | encrypts refresh tokens and stored AI keys at rest |
| `VAPID_PRIVATE_KEY` | Web Push |
| `FOI_GUIDE_TOKEN` | the FOI legal guide MCP |
| `ADMIN_USERNAMES` | Salesforce usernames that see the admin pages |
| `SF_RO_CLIENT_ID`, `SF_RO_CLIENT_SECRET` | read-only integration user (bridge) |
| `SF_RW_CLIENT_ID`, `SF_RW_CLIENT_SECRET` | read-write integration user (commissioners sync) |
| `TOKEN_PEPPER` | key of the bridge's token hashes |
| `ODATA_API_KEY` | odata.org.il API key |
| `DATABASE_URL` | Postgres, injected by the host |

## Data

The repository holds code and metadata only. Real case data, mail, exports, backups and screenshots stay out of it
(`.gitignore`); the in-app guide's screenshots are uploaded by an admin and served to signed-in users only.

## Security

Found a vulnerability? Please report it privately to the repository owner rather than opening a public issue.
