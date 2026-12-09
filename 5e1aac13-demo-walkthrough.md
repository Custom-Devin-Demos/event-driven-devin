# PACCAR Release Center — demo walkthrough

**URL:** `/release-center` (also `/oncall/c/5e1aac13`). Unlisted: it is not on the hub.

1. **The screen.** I open Release Center, the Azure DevOps-style portal PACCAR's connected-vehicle engineers use to ship PACCAR Connect services to AKS. On the left are two pipelines; `connect-ota-api` — the service that pushes over-the-air software campaigns to Kenworth, Peterbilt and DAF trucks — is selected. Release 2026.12.3 is ready: one commit that retries MX-13 ECU flashes after a weak-cellular drop. The Environments panel shows Staging, North America and Europe all on 2026.12.2.

2. **The action.** I click **Run pipeline**. The stages light up one by one: Build, tests, push to Azure Container Registry, deploy to Staging, deploy to Production · North America. The Environments panel flips Kenworth and Peterbilt to 2026.12.3.

3. **The failure.** The last stage, **Production · Europe** (`aks-connect-prod-weu`, the DAF fleet), turns red. The job log shows the Release Center API returned a 500 and the deployment never started, and a red **Release blocked** banner says DAF trucks are still on 2026.12.2. North America got the fix; Europe didn't.

4. **The alert.** That 500 pages on-call in Microsoft Teams (Slack if Teams isn't configured): "5xx rate — PACCAR Release Center: Run pipeline", owner team `connect-platform-oncall`, with the symptom and impact.

5. **Devin on call.** Devin picks up the alert from the thread, finds that a config change moved the EU secrets to a new Key Vault using a different reference format, fixes the code that reads those references, and opens a PR listing which vault each EU secret now resolves from. It posts findings and the PR link back in the thread and doesn't deploy or merge.

6. **The contrast.** If asked, I select `connect-remote-diagnostics` and run it: all three environments, including Europe, deploy fine.

**Reset:** click **Reset** in the footer to return the page to its opening state; the failure is still in place, so Run pipeline fails the same way again (and pages again).
