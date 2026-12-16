# SAS Model Manager — demo run sheet (`/sas`, slug `4c0bd211`)

Synthetic replica of SAS Model Manager on SAS Viya (Projects and Models category views with tiles, project Models tab, model card with Model Health gauges, Publish Models dialog, Deployments, Tasks). Built from SAS's public Model Manager demo videos (overview, *Manage Models with SAS Model Manager*, *Model Card*) and the publishing documentation. Data is a fictional bank's model inventory. Internal demo only — not affiliated with SAS Institute Inc.

| URL | Use |
|-----|-----|
| `/sas` (also `/sas-viya`, `/sas-model-manager`, `/4c0bd211`) | Live demo: real Sentry + `#automated-alerts` + Devin session |
| `/sas?reports=off` | Rehearsal: same failure, no alert or session |
| `?reset=1` or <kbd>Alt</kbd>+<kbd>R</kbd> | Clear the models you published |

Before going live, pick your identity on the hub (`/`) so `devinUserId` / `devinOrgId` / `devinEmail` are in localStorage — the session lands in that org (Bobby: `org_69IXJFLrljx8zSAw`) and the alert @-mentions you.

## Act 1 — Event-driven incident response (≈3 min)

1. Open `/sas`. Tour **Projects**: tiles, four projects, two already published.
2. Open **Card Fraud Detection**. The champion is the new *Gradient Boosting (ONNX Fraud Scorer)*; the DS2 challenger is what runs in production today. Optionally open the champion's model card (all three health gauges pass, *Not published*).
3. Select the champion → **Publish** → destination *SAS Micro Analytic Service (maslocal)* → **Publish** → **Failed to publish** (`MODEL_PUBLISH_FAILED`, `TypeError … reading 'destinations'`).
   - Planted defect: `buildPublishPackage` looks up `SCORE_CODE_PACKAGING[model.scoreCodeType]`, which has no `ONNX` entry. Keep it on `main`.
4. Show it is scoped: **Projects → Home Equity Analysis** → select the champion → **Publish** → *Published successfully*; it appears under **Deployments**.
5. Switch to Slack `#automated-alerts`: alert card with the Sentry issue and the Devin session link. Open the session — Devin traces the culprit, adds ONNX packaging (and a clear validation error for unknown score code types), adds a regression test and opens a PR.

## Act 2 — AI-led product development, Jira → tested PR (≈5 min)

Ticket: [BED-53 — Model card: show Performance Monitoring trends and drift status](https://cog-gtm.atlassian.net/browse/BED-53) (BN ENG Demo project). On any model card, **Model Health → Performance Monitoring** is an empty state today; the API already returns each model's quarterly `monitoring` history (`ks`, `misclassification`, `psi`), so the ticket is buildable in one session.

Start a Devin session (or assign the ticket to Devin) with:

> Implement Jira BED-53 in COG-GTM/event-driven-devin. Read the ticket's acceptance criteria, build it in the SAS Model Manager demo (`app/public/verticals/4c0bd211.html`, `app/services/verticals/4c0bd211.js`), add unit tests, run lint + tests, test it in the browser at `/sas?reports=off`, open a PR linked to BED-53 with before/after screenshots and a recording, and comment the PR link on the ticket. Do not fix the planted publish failure.

Show: Devin reading the ticket → plan → code → tests → browser recording → PR → Jira comment.

## Files

`app/public/verticals/4c0bd211.html`, `app/services/verticals/4c0bd211.js`, `app/routes/verticals/4c0bd211.js`, `config/customers/4c0bd211.js`, `tests/4c0bd211-model-publish.test.js`.
