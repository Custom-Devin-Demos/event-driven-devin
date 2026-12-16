# BeyondTrust Pathfinder Password Safe — demo run sheet (`/beyondtrust`, slug `a137e241`)

Synthetic replica of BeyondTrust Password Safe on the Pathfinder platform (Password Safe Home tiles and Resource Brokers, Accounts grid with Browse by Category / Quick filter / Access panel, Requests, Approvals, Sessions, Admin Session, Managed Accounts, Managed Systems). Built from BeyondTrust's public Pathfinder documentation screenshots and the *Password Safe: Privileged Password Management Demo* video. The tenant (Meridian Health), systems, accounts and people are fictional. Internal demo only — not affiliated with BeyondTrust Corporation.

| URL | Use |
|-----|-----|
| `/beyondtrust` (also `/password-safe`, `/pathfinder`, `/a137e241`) | Live demo: real Sentry + `#automated-alerts` + Devin session |
| `/beyondtrust?reports=off` | Rehearsal: same failure, no alert or session |
| `?reset=1` or <kbd>Alt</kbd>+<kbd>R</kbd> | Clear the requests you submitted |

Before going live, pick your identity on the hub (`/`) so `devinUserId` / `devinOrgId` / `devinEmail` are in localStorage — the session lands in that org (Bobby: `org_69IXJFLrljx8zSAw`) and the alert @-mentions you.

## Act 1 — Event-driven incident response (≈3 min)

Story: a DBA is paged because the nightly claims ETL into Snowflake failed. They go to Password Safe for just-in-time access to the ETL service account — and the request itself breaks, which is exactly when teams fall back to standing privileges.

1. Open `/beyondtrust`. Tour **Password Safe Home** (tiles, Resource Brokers), then **Managed Systems**: `snowflake-prod` is *NEW*, onboarded by Discovery Scan last week.
2. **Password Safe** tile → **Accounts** (Favorites). On `svc_snowflake_etl` click **Access** → enter a reason (e.g. `INC0049301 - nightly claims ETL failed, rerun COPY INTO`) → **Submit Request** → *The request could not be submitted* (`ACCESS_REQUEST_FAILED`, `TypeError … reading 'changeAfterRelease'`).
   - Planted defect: `buildRelease` looks up `PLATFORM_RELEASE_HANDLERS[system.platform]`, which has no `Snowflake` entry. Keep it on `main`.
3. Show it is scoped: **Access** on `administrator` (EHR-APP-01, Windows) → **Submit Request** → *Request approved* → **Retrieve Password**. It appears under **Requests** with Retrieve Password / Check-in actions.
4. Switch to Slack `#automated-alerts`: alert card with the Sentry issue and the Devin session link. Open the session — Devin traces the culprit, adds a Snowflake release handler (and a clear validation error for platforms without one), adds a regression test and opens a PR.

## Act 2 — AI-led product development, Jira → tested PR (≈5 min)

Feature stories live in Jira project BED (BN ENG Demo), titled `BeyondTrust Password Safe: …`. Each is buildable in one session against data the API already returns:

- [BED-55](https://cog-gtm.atlassian.net/browse/BED-55) **Approvals** — approve / deny pending requests (`approvals` in the workspace).
- [BED-56](https://cog-gtm.atlassian.net/browse/BED-56) **Sessions** — completed-session detail with the recorded command log (`sessions.completed[].commandLog`).
- [BED-57](https://cog-gtm.atlassian.net/browse/BED-57) **Managed Accounts** — password rotation health: failed / overdue rotations (`lastChangeResult`, `nextChange`).

Start a Devin session (or assign the ticket to Devin) with:

> Implement Jira BED-<n> in COG-GTM/event-driven-devin. Read the ticket's acceptance criteria, build it in the BeyondTrust Password Safe demo (`app/public/verticals/a137e241.html`, `app/services/verticals/a137e241.js`, `app/routes/verticals/a137e241.js`), add unit tests, run lint + tests, test it in the browser at `/beyondtrust?reports=off`, open a PR linked to BED-<n> with before/after screenshots and a recording, and comment the PR link on the ticket. Do not fix the planted Snowflake access request failure.

Show: Devin reading the ticket → plan → code → tests → browser recording → PR → Jira comment.

## Files

`app/public/verticals/a137e241.html`, `app/services/verticals/a137e241.js`, `app/routes/verticals/a137e241.js`, `config/customers/a137e241.js`, `tests/a137e241-access-request.test.js`.
