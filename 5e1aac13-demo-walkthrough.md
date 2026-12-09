# Release Center — demo walkthrough

**URL:** `/release-center` (also `/5e1aac13`). Unlisted: it is not on the hub.

1. **The screen.** I open Release Center, the Azure DevOps-style portal connected-vehicle engineers use to ship fleet services to AKS. On the left are two pipelines; `connect-ota-api` — the service that pushes over-the-air software campaigns to trucks in North America and Europe — is selected. Release 2026.12.3 is ready: one commit that retries ECU flashes after a weak-cellular drop. The Environments panel shows Staging, North America and Europe all on 2026.12.2.

2. **The action.** I click **Run pipeline**. The stages light up one by one: Build, tests, push to Azure Container Registry, deploy to Staging, deploy to Production · North America. The Environments panel flips North America to 2026.12.3.

3. **The failure.** The last stage, **Production · Europe** (`aks-connect-prod-weu`, the EU fleet), turns red. The job log shows the Release Center API returned a 500 and the deployment never started, and a red **Release blocked** banner says EU trucks are still on 2026.12.2. North America got the fix; Europe didn't.

4. **The alert.** That 500 posts an alert card to the Microsoft Teams channel the Devin automation watches (Slack if Teams isn't configured), with the error, the failing stage and the run number.

5. **Devin on call.** I click **Watch Devin** on the card. It opens the Devin automation, and the newest run at the top is the session that picked up the alert. (On the Slack fallback, use **View in Devin** in the alert thread instead.) In that session Devin works in the terminal first: it starts the app, reproduces the 500 with curl, and runs a script that checks every environment's Key Vault references, which shows only Europe failing. A config change moved the EU secrets to a new Key Vault with a different reference format. Devin writes a regression test, shows it failing, fixes the code that reads those references, and shows it passing with the full test suite. It re-runs the curl to show all six stages green, then records the verification with a terminal window open next to the browser: the diff, the regression test, the full suite and the curl, then both pipelines in Release Center. It opens a PR listing which vault each EU secret now resolves from, with the before and after terminal output and the recording. It posts findings and the PR link back in the thread and doesn't deploy or merge.

6. **The contrast.** If asked, I select `connect-remote-diagnostics` and run it: all three environments, including Europe, deploy fine.

**Reset:** click **Reset** in the footer to return the page to its opening state; the failure is still in place, so Run pipeline fails the same way again (and pages again).
