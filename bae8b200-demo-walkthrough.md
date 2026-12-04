# Harrison.Rad 2 — Draft report on-call demo (`bae8b200`)

Native On-Call skin modelled on Harrison.ai's public browser app (chat.harrison.ai, Harrison.Rad 2), which drafts X-ray and CT reports with each finding linked to the image it describes. Synthetic worklist; not affiliated with Harrison.ai.

## URLs

- `/oncall/c/bae8b200`, `/bae8b200`, `/harrison-rad`, `/harrison-rad2`
- API: `POST /api/oncall/reportdraft/drafts` (the page posts to `/api/bae8b200/drafts`; the on-call shim reroutes it)

## Flow

1. Open `/harrison-rad`. The worklist has **CT Brain non-contrast** (`RAD2-CTB-0412`, selected) and **Chest X-ray PA** (`RAD2-CXR-0388`). Scroll the CT slices with the slider.
2. **Planted failure:** with the CT Brain study selected, click **Draft report** → HTTP 500, the panel shows "We couldn't draft a report for this study. Please try again. Reference: …". The 500 posts the alert card `5xx rate — Harrison.Rad 2: Draft report` to Teams (`ONCALL_TEAMS_WEBHOOK_URL`). The app starts no session for Teams-only alerts, so the Teams channel responder (as for the SLB skin) starts the normal Devin session from the card; the skin's `devinSession.promptAppendix` is added to the Teams card as notes for that responder.
3. **Healthy path:** select **Chest X-ray PA** → **Draft report** → a structured report (Lines and tubes, Lungs and pleura, Heart and mediastinum, Bones and soft tissues, Impression) with 4 linked findings; clicking a finding outlines its region on the image.

Root cause (for the responder to find, do not fix in the demo branch): the CT Brain study arrives with DICOM BodyPartExamined `HEAD`, but the report template sync keyed the CT Brain template as `BRAIN`, so the template lookup is undefined.

## Jira

A companion feature ticket in the MP project (link in the PR) can start a normal Devin session from Jira; it does not touch the planted failure.

## Assets

CT slices and fonts are self-hosted copies from chat.harrison.ai's public homepage; the chest X-ray is the Wikimedia Commons "Normal posteroanterior (PA) chest radiograph (X-ray).jpg" (Mikael Häggström).
