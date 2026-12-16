---
name: quantum-metric-friction-triage
description: Investigate a Quantum Metric Experience Alert using QM MCP friction and replay evidence, then open a journey regression PR.
---

# Quantum Metric friction triage

1. Start from the Quantum Metric Experience Alert. Note its friction ID, affected journey and triggering session ID. Use the registered **QM Demo** MCP connector for the Cat checkout demo. Use QM as the source of experience evidence; if the connector is unavailable, report the gap instead of switching to a different observability connector.
2. Call `get_friction_ranking` to assess priority by estimated revenue at risk. Call `get_friction_details` with the alert's `friction_id` to quantify revenue at risk, affected sessions and conversion drop for the flagged journey. Distinguish illustrative estimates from observed demo failures.
3. Call `get_session_replay` with the alert's exact `session_id`, not the latest sample. Identify the broken interaction and API result. Correlate the replay request ID with application logs or Datadog (service `6d7f6f98-api` for the Cat demo).
4. Inspect the pricing and checkout code in `COG-GTM/event-driven-devin` and reproduce the journey without `reports=on`. Explain the root cause and customer impact in the originating alert thread; link the evidence supporting the diagnosis.
5. Open a reviewable fix PR with a Playwright regression for the flagged journey. For the Cat demo, use `e2e/6d7f6f98-checkout.spec.js` to walk Cart → Delivery → Payment → Review & Place Order. Remove the expected-failure annotation once the dealer **Place Order** failure is fixed; verify a confirmation and expected total for both dealer and retail. Link the PR and verification in the alert thread. Do not merge or deploy.
6. Close with: **QM will measure recovered revenue after release.** Do not report the estimated revenue at risk as a measured recovery.
