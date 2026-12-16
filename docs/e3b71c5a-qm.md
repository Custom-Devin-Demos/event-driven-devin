# Health100 demo replica (e3b71c5a): Quantum Metric → Devin demo

The Health100 demo replica (`/e3b71c5a`, `/health100`) is a desktop-web replica of the Health100 experience (member home with Haio, prescriptions, benefits, Shop Plans) built by Cognition with synthetic members and telemetry; it is not connected to CVS Health or Health100 production systems and every page says so. It has two journeys whose page and API names mirror Quantum Metric's `health` demo subscription (workspace "Demo Quick Links", synthetic Quinn & Murray traffic). Quantum Metric has the experience evidence but no code behind it; this app has the code. Together they let a presenter go from a real Quantum Metric friction to a fix PR.

Everything is synthetic. Open every run with: "this is dummy data, not your instance". The app does not send data to Quantum Metric and Quantum Metric does not call the app.

## The two planted frictions

| | Shop Plans: review-options 500 | Prescription Refill: ZIP validation |
| --- | --- | --- |
| Quantum Metric evidence | `API 500 Error` on `https://api.quinnandmurray.com/api/v1/review-options`; Shop Plans funnel drops hardest after Review Plan Options | `Form Validation Error` “ZIP code must be 5 digits” on `/application/pharmacy-refill/delivery-options`; Prescription Refill funnel drops at Delivery Options |
| Page in the app (reached by walking the journey; a cold load of a later step returns to step 1) | `/health100#/application/shop-plans/review-options` | `/health100#/application/pharmacy-refill/delivery-options` |
| API | `POST /api/e3b71c5a/v1/review-options` | `POST /api/e3b71c5a/v1/refill` |
| What the member sees | “We couldn’t load your plan options” for the prefilled applicant (born 1959) | “ZIP code must be 5 digits” for the prefilled Boston address (02118) |
| Signal in our stack | HTTP 500 and an error log; a Sentry event only on the first `reports=on` failure | HTTP 422 and a warn log only. No 5xx, no Sentry issue, no alert |
| Code | `app/services/verticals/e3b71c5a-plans.js` | `app/services/verticals/e3b71c5a-address.js` |
| Works for | Applicants under 65 | ZIP codes that do not start with 0 |

Both defects are deliberate and stay in place so Devin fixes them live. Unit tests named `planted defect: …` in `tests/e3b71c5a.test.js` and `test.fail()` annotations in `e2e/e3b71c5a-journeys.spec.js` pin the current behaviour; a fix PR replaces the test and removes the annotation for the friction it fixes.

## Triggers

- **Prompt-led (default).** The presenter shows the friction in Quantum Metric, then asks Devin in one line. Devin uses the Quantum Metric MCP and the `quantum-metric-health-triage` skill.
- **Alert-led (opt-in).** Open `/health100?reports=on` (with `sessionSecret` when `SESSION_SECRET` is set) and walk Shop Plans as the prefilled applicant. The first review-options 500 posts one alert through `createSessionAndAlert()` with a Quantum Metric experience block and starts a Devin session. The alert is posted by this app, not by Quantum Metric: the `health` workspace has no alert webhooks. Its numbers are a snapshot of the demo subscription and the responder is told to re-query. `POST /api/e3b71c5a/v1/reset` re-arms it (send the `x-session-secret` header or `?sessionSecret=` when `SESSION_SECRET` is set). Without `reports=on` nothing is posted. The ZIP friction never alerts, by design.

## Requirements

The Devin org needs the Quantum Metric MCP (`https://api.quantummetric.com/mcp`, OAuth) connected to a user with access to the `health` subscription. Without it the skill reports the gap rather than switching connectors.
