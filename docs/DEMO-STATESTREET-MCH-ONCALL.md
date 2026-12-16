# State Street eHorizon NAV Oversight

Open `/oncall/c/c80a3b7f` or `/statestreet-mch-oncall`. The skin uses synthetic fund data and a separate NAV cycle from `/statestreet-mch`.

| Flow | Action | Console result | Response path |
| --- | --- | --- | --- |
| NAV strike alert | Press **Strike NAV** on the preselected `SSGA-EM-0219`. | HTTP 500; no NAV struck. | The skin posts a Slack alert and starts a scoped investigation in its thread. No Datadog incident is declared. |
| Distribution incident | Select `SSGA-EQ-0042`, press **Strike NAV**, then **Release to TA**. | Strike HTTP 200; release HTTP 503. The NAV stays struck and unpublished. | The release API declares a Datadog SEV-1 and queues the configured skin participant for the incident channel. Successful declarations are reused for five minutes. |

Datadog must have Slack channel creation enabled with a naming template that begins with severity and incident (e.g. `sev-1-incident-<publicId>-`) for the incident monitor to pick up the new channel. The Slack invite bot needs channel read, join, and invite scopes. The two flows have independent investigation instructions.

For local verification, run the server with Slack, Datadog, Sentry and Devin outbound credentials disabled. For a distribution API rehearsal on a configured server, send `X-Demo-Alerts: off` to retain the NAV response without declaring an incident. The Playwright test uses that header for release and intercepts the browser's strike alert request.
