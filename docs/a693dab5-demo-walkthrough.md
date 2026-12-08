# Fleet Health Console — what I show

**Opening.** “I’m looking at the latest readings for each engine. I filter to Meridian Pacific Express (MPX). Its readings are stale: nothing new has reached the fleet view.”

**Failure.** “I open Pipeline Runs, select MPX and click **Run pipeline now**. The run turns red. It took in rows, but it published zero. Here’s the exact step that failed, and the later steps it never reached.”

**Investigation.** “I open this run’s **Run evidence** panel. It shows the incoming file version, the input row count, the error, and the previous successful publish. The run and request IDs let me pull up the same event and related logs rather than a look-alike failure.” On the recording, show the alert’s run in read-only mode if available and its matching Sentry event and server logs. For a local reproduction, label it as such, show the failing CLI exit and capture its new run and request IDs separately.

**Verification.** “On the fix branch, I select the same operator and click the same button. This time the run succeeds and publishes rows. I go back to Fleet Health, filter to MPX and open an engine. Its fresh timestamp and new snapshots show the pipeline actually updated the fleet.”

**Caveat.** This is a synthetic fleet. It does not use customer systems or data.

**Reset a rehearsal.** Restart the local demo server to restore the seeded state. Keep external alert credentials out of rehearsal and enable the live trigger only for the intended live incident.

## Recorded checks

1. Open local `/fleet-health`: the existing brand and navigation load, and the seeded MPX filter shows stale engines.
2. Go to Pipeline Runs, select MPX and click **Run pipeline now**: the new run is **Failed**, normalize is **Failed**, publish is **Not run**, and zero rows are published. Show the stage logs with the actual error and request ID.
3. Reload the run URL read-only: the same run ID and logs reappear without posting a new run. Correlate those IDs with local server output.
4. Select Southwind Airlines (SWA) and run it as a control: all five stages complete and rows publish. Do not label this as a fix for MPX.
5. For the actual remediation recording, repeat steps 1–3 on the fix branch with a fresh local server and MPX. Assert **Succeeded**, **publish · Completed**, nonzero published rows, and current MPX data in Fleet Health and engine detail. Show the now-green CLI and schema contract suite.
6. Restart the unchanged demo server for reset, then verify the initial stale MPX state returns, without opening another live alert.
