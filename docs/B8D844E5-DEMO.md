# DEMO.md — Holiday uptime: iOS store pickup incident (b8d844e5)

Presenter: Ian Hodge. Audience: Jason Morris, CTIO. Length: 12–15 min (60-min extension at the end).

Stack shown: Java 21 + Spring Boot 3.3 + Spring Kafka, Kafka (KRaft), Docker Compose (Kubernetes-ready images), GitHub + GitHub Actions, React storefront. All data is synthetic; no real orders.

| Piece | Where |
|---|---|
| Storefront (local) | http://localhost:8080/ (`?ops=1` or Alt+. opens the presenter drawer; `?reports=off` never pages) |
| Storefront (hosted, once deployed) | https://devindemos.com/b8d844e5/ |
| Service code | [COG-GTM/inventory-availability-service](https://github.com/COG-GTM/inventory-availability-service) (local clone: `~/repos/inventory-availability-service`) |
| iOS app | [COG-GTM/nordstrom-ios](https://github.com/COG-GTM/nordstrom-ios) (SwiftUI; Order Pickup calls the inventory service and sends `X-Client-Platform: ios`) |
| Alert bridge | `POST /api/b8d844e5/incident` in checkout-api → alert card in Slack `#oncall-alerts` → pages the Holiday Uptime Bot (`B8D844E5_UPTIME_BOT_ID`), or starts a plain Devin session if the page fails |
| Holiday Uptime Bot | [Bot page](https://devin-gtm.devinenterprise.com/org/devin-gtm/bots/efeb9010865446e38e0e696ba5f1fa0e), id `bot-efeb9010865446e38e0e696ba5f1fa0e`. Posts health reports and incident updates in Slack `#nordstrom-holiday-uptime` (`C0CNKRCLWM7`). Opens PRs on its own; never merges or deploys. |
| Planted defect | `StoreStockProjection.apply()` has no rule for `RETURN_RESTOCKED`; the unlimited-retry error handler parks the Seattle partition behind it. Kept on `main`. |

## Framing (1 min, before the run sheet)

Open with the Gap story from [Fortune, 25 Nov 2026](https://fortune.com/2026/11/25/after-a-week-of-outages-that-put-it-resiliency-to-the-test-cios-are-already-preparing-for-the-next-disruption-2/): Gap runs Devin as an agent that watches the technical health of its online business around the clock, investigates root causes, develops tested fixes and hands them to engineers to validate. Then: "Here is that same loop on a mobile shopping app, on the busiest evening of the year." Do not present anything on screen as Nordstrom production data; it is a synthetic demo app.

NordAssist: position Devin as a worker NordAssist (or the PDLC Agents Platform) dispatches with one API call, not as a replacement for it. Step 9 shows the call.

## Before the meeting (10 min)

1. `cd inventory-availability-service && docker compose down -v && docker compose up -d --build`, wait ~40 s.
2. Check the defect is live: `curl -s 'localhost:8081/api/inventory/ops/store-stock?storeId=store-0001&sku=402771-HGRY-M'` → `posOnHand: 5`, `available: 0`, `stall.eventType: RETURN_RESTOCKED`.
3. For a live alert, run checkout-api with Slack/Devin credentials and start the inventory service with `ONCALL_INCIDENT_URL=http://host.docker.internal:3000/api/b8d844e5/incident` (hosted: already wired). Set your identity once in the browser console so the session lands in your account: `localStorage.devinUserId='user-1b1f980e05fc48cda0522576f88742d9'; localStorage.devinOrgId='org_69IXJFLrljx8zSAw'` (a Devin user ID is required; an email alone does not set the session owner).
4. Open Slack `#oncall-alerts`, Slack `#nordstrom-holiday-uptime`, the Holiday Uptime Bot page, and the iOS Simulator (or the storefront) side by side.
3a. iOS app: on a Mac, build and run `COG-GTM/nordstrom-ios` on the iOS Simulator against this inventory service, following the "Order Pickup with the inventory service" section of its README (the same section the macOS child follows). The browser `localStorage` identity in step 3 does not apply to the app: unless the report carries a Devin org ID, checkout-api needs `DEVIN_ORG_ID` (or this customer's override) set, or neither the Bot page nor the fallback session runs.
4a. Bot paging: set `B8D844E5_UPTIME_BOT_ID=bot-efeb9010865446e38e0e696ba5f1fa0e` and `B8D844E5_UPTIME_BOT_URL=https://devin-gtm.devinenterprise.com/org/devin-gtm/bots/efeb9010865446e38e0e696ba5f1fa0e` on checkout-api (without the URL the Slack thread may get no link to the Bot). The Devin API key checkout-api uses for this customer must be allowed to message the Bot. The key is the first one set of `DEVIN_SERVICE_KEY_B8D844E5`, `DEVIN_SERVICE_KEY`, `DEVIN_API_KEY_B8D844E5`, `DEVIN_API_KEY`, so on the hosted deploy the shared service key wins unless `DEVIN_SERVICE_KEY_B8D844E5` is set; a key that may only create sessions gets a 403 on the page and the bridge falls back to a plain session (seen in the 1 Dec rehearsal).
4b. Health check: the Bot runs `scripts/holiday-health-check.sh` from `inventory-availability-service` (read-only: consumer lag and stalls, POS vs availability for all 32 store/SKU pairs) and posts the report in `#nordstrom-holiday-uptime`. Green on a fixed build; on `main` it lists the stalled partition and the three mismatched store/SKU pairs. On a red report the Bot opens a fix PR and never merges it.
5. Preflight (found in the dry run): the shared demo Slack responder (automation `auto-3a0fd471570643e498aadb9d0558c5f6`) also reacts to `#oncall-alerts` and starts a second fix session/PR. Ask its owner to pause or exclude these alerts, or set `B8D844E5_SLACK_CHANNEL_ID` to a dedicated channel (it only affects this demo; leave the shared `SLACK_ONCALL_ALERTS_CHANNEL_ID` alone).
6. Make sure DeepWiki has indexed `COG-GTM/inventory-availability-service` (add it in Devin repo settings); in the dry run it was not indexed yet, so the DeepWiki step fell back to reading code.

## Run sheet

| # | Say | Do |
|---|---|---|
| 1 | "Black Friday, 6 pm. A shopper in Seattle wants this sweater for pickup tonight." | iOS app on the Simulator → Heather Grey, M → Order Pickup → Nordstrom Downtown Seattle. Use the iOS app for the Bot path: only a report with `X-Client-Platform: ios` pages the Bot and gets the Simulator proof. The web storefront shows the same refusal, but its alert starts a plain session. |
| 2 | "The store has five on the shelf. We tell her it's sold out." | **Place order** → the app refuses the order (storefront: red "Sorry, we couldn't place your order"). In the storefront, Alt+. shows POS 5 vs availability 0, partition 1 stuck on `RETURN_RESTOCKED`. |
| 3 | "You've run this war room. Nobody is reading consumer lag at 6 pm on Black Friday." | Slack `#oncall-alerts`: card with client (iOS app), store, SKU, POS vs service, partition, offset, retries. The thread reply links the Bot's conversation when the page succeeds (the lead session is on the Bot page, step 3a), or the plain session on fallback. |
| 3a | "The page goes to a Bot whose whole job is holiday uptime. It was already on watch." | Slack `#nordstrom-holiday-uptime`: the Bot's on-watch line and health report, then its incident start update. Open the Bot page: one lead session on its board, no second lead on a repeat page. If the page failed (fallback), the lead is not on the Bot's board: open the plain session linked in the `#oncall-alerts` thread instead. |
| 4 | "Devin reads the service the way a new engineer would — DeepWiki first, then the code." | Open the session: DeepWiki question, `docker compose up` with Kafka on its own machine, curl reproduces the 409 and the stalled offset. |
| 5 | "It finds the return event the projection never learned, fixes it, and proves it with a Kafka test — not a skip or a dead-letter hack." | Show the diff (`RETURN_RESTOCKED` handled, idempotent by `eventId`) and the new unit + embedded-Kafka tests. |
| 6 | "Normal pull request. Your CI, your reviewers. Devin Review comments too." | PR → GitHub Actions green → Devin Review comments. Nobody merges live. |
| 7 | "And the proof that matters to the shopper." | Web path only: Devin's browser, same store, **Place order** → "Ready for pickup at Nordstrom Downtown Seattle". On the iOS path the proof is the Simulator recording in step 8; skip this step. |
| 8 | "Same proof in the app itself. Devin built and ran your kind of iOS app on its own Mac." | iOS path only: open the macOS child session from the lead: Xcode build, the app on the iOS Simulator, BEFORE recording (pickup refused) and AFTER recording on the fix branch (pickup confirmed). |
| 9 | "That session was started by one API call — that's what NordAssist or your PDLC platform would do." | Show the page in the bridge (`createSessionAndAlert` in `app/services/devin-session.js`): `POST /v3/organizations/{org}/sessions/{bot-id}/messages` to the Bot, with `POST /v3/organizations/{org}/sessions` as the fallback that starts a plain session. Devin is the worker your PDLC Agents Platform dispatches; you keep the routing, policy and audit. |

Who merges and deploys: the service owner reviews and merges the PR in `COG-GTM/inventory-availability-service`. That merge does not trigger a deploy: an event-driven-devin maintainer then runs the **Deploy to EC2** workflow manually (workflow_dispatch), which rebuilds `/b8d844e5/` from the service's `main`. Devin never merges or deploys.

## Objections

- *"We're building our own agent platform."* — Good: keep it. This is one API call from it; Devin brings the sandboxed machine, the tooling and the review loop.
- *"Would it just skip the bad record?"* — The repo's AGENTS.md forbids weakening the error handler; review would catch it, and the test proves the stock is right.
- *"Security?"* — Runs in our VPC or yours, scoped repo access, every change is a PR.

## 60-min extension

Ask Devin to fan out: one child session per sibling consumer (e.g. fulfillment, price) to check for unhandled event types with the same pattern and open one PR each.

## Reset (2 min)

1. Close (don't merge) any fix PR; delete its branch.
2. `cd inventory-availability-service && docker compose down -v && docker compose up -d --build` (hosted: on the host run `docker compose --profile b8d844e5 rm -sfv b8d844e5-kafka b8d844e5-pos b8d844e5-inventory`, then run **Deploy to EC2**, so Kafka starts with an empty topic). The topic and projection rebuild from the seed with the defect.
3. Alert dedupe clears after 10 min, or restart checkout-api.
4. Re-run step 2 of "Before the meeting".
