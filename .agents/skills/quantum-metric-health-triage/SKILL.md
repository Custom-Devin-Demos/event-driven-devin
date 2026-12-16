---
name: quantum-metric-health-triage
description: Turn a Quantum Metric friction in the health demo subscription (Shop Plans, Prescription Refill) into a diagnosed root cause and a fix PR against the Health100 demo replica journeys.
---

# Quantum Metric health friction triage

Everything here is synthetic: Quantum Metric's `health` demo subscription (Quinn & Murray traffic) and the Health100 demo replica app (`/e3b71c5a`, `/health100`). Never describe either as a customer's production data. Any alert for this demo is posted by the app or the presenter, not fired by Quantum Metric; say so if asked.

1. Use the **Quantum Metric** MCP as the only source of experience evidence. Call `get_context` first and confirm the `health` subscription. If the MCP is unavailable or unauthorized, report the gap; do not substitute another observability connector or invent numbers.
2. Quantify the friction for the last 7 days with `run_query` (pass `time_phrase`), `run_funnel` or the Triage Center dashboard cards (`get_dashboard_card_data`, dashboard `1b5b5d98-b11e-4188-af50-f5687fb27972`). Report sessions affected, where the journey stops, and the device split when it matters. Pull one or two example sessions (`run_query` for session IDs, then `get_session_summary`) and link their replays.
3. Map the Quantum Metric page or API name to the demo app using `docs/e3b71c5a-qm.md`. The names line up on purpose:

   | Quantum Metric | Demo app |
   | --- | --- |
   | `API 500 Error` on `/api/v1/review-options`, Shop Plans funnel | `POST /api/e3b71c5a/v1/review-options`, `app/services/verticals/e3b71c5a-plans.js` |
   | `Form Validation Error` “ZIP code must be 5 digits” on `/application/pharmacy-refill/delivery-options` | `POST /api/e3b71c5a/v1/refill`, `app/services/verticals/e3b71c5a-address.js` |

4. Reproduce the journey locally without `reports=on` (`npx playwright test e2e/e3b71c5a-journeys.spec.js`). The spec marks each planted failure with `test.fail()`. Find the root cause in code; Quantum Metric shows who is affected and where, not why.
5. Open a reviewable fix PR in `COG-GTM/event-driven-devin`: fix only the friction you were asked about, remove its `test.fail()` annotation, and replace the matching `planted defect` test in `tests/e3b71c5a.test.js` with one that asserts the fixed behaviour. The two review-options alert tests in that file use the same 65+ applicant to force a 500; after a pricing fix, make them force the failure another way (for example by mocking `quotePlans` to throw) so the alert path stays covered. Leave the other planted defect in place. Run `npm test -- tests/e3b71c5a.test.js` and the Playwright spec. Do not merge or deploy.
6. Report in three parts: impact from Quantum Metric (with the time window), root cause in code, and the PR with its verification. Close with: **Quantum Metric will show the recovery after release.** Do not present the affected-session count as a measured recovery, and do not claim a change in Digital Health Score; it lags and is not a real-time signal.
