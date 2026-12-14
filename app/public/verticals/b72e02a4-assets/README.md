# Sovos Sales & Use Tax returns demo

Layout follows the Sovos Compliance Network demo (`7c9d826f`): dark navy navigation with the workspace selector, page tabs, summary cards and a returns table. No Sovos code, scripts or customer data are used. The seller (Larkspur Outdoor Co.), amounts and confirmations are synthetic. Filing is a demo stand-in; nothing is sent to any tax agency. This is an unlisted demonstration, not a Sovos service. All trademarks belong to their owners.

## Incident flow

1. Open `/sovos-demo` (alias of `/b72e02a4`). November 2026 is selected with all eight returns checked.
2. Choose **Prepare & file 8 returns**.
3. The API returns HTTP 500 `RETURN_FILING_FAILED` with `TypeError: Cannot read properties of undefined (reading 'dueDay')`. The page shows that nothing was filed.
4. The service captures the exception in Sentry and calls the shared instant alert/session flow (`createSessionAndAlert`, default Slack channel). The prompt tells Devin to find the root cause and open a PR against `main` without merging.
5. Retries within 60 seconds (`SOVOS_SUT_ALERT_COOLDOWN_MS`) fail the same way without a second alert.
6. Healthy paths: uncheck **LA-RSC Louisiana (remote sellers)** and file the other seven, or switch to October 2026 and file all seven.

The intentional defect is in `buildFilingSchedule` in `app/services/verticals/b72e02a4.js`: Louisiana remote-seller registration (`LA-RSC`, new on 2026-11-01) has liabilities in `PERIODS` but no entry in `FILING_CALENDAR`. Keep it in the demo baseline. Run local checks without Sentry/Slack/Devin credentials so no real sessions start.
