# Royal Caribbean — Cruise Planner incident demo

The unlisted Royal Caribbean On-Call skin is available at `/oncall/c/8ec31d7a` (also `/royal-caribbean`, `/rccl` or `/8ec31d7a`). The demo includes cruise search and sailing details, My Trips, Cruise Planner, and add-on checkout. Guest, reservation, pricing and confirmation data are synthetic. No live reservation, payment, or Royal Caribbean API is used.

## Greenfield: spec to prod

Open **My Trips → Plan My Cruise → Port Day Planner** to show the roadmap tab. The [feature spec](8ec31d7a-port-day-planner.md) defines the new itinerary preview end to end: guest experience, booking-scoped APIs, acceptance criteria, tests, and release checks. The tab is a placeholder; the demo is about building the feature from the spec, not fixing a legacy implementation.

1. After this vertical lands on `main`, open [RCCL-1: Build Port Day Planner in My Royal Cruise](https://cog-gtm.atlassian.net/browse/RCCL-1). The story is staged with `rccl-greenfield`, not a trigger label. To seed it if absent, set `JIRA_API_TOKEN` in your shell and run `node scripts/seed-8ec31d7a-jira.js`; the command reuses a matching story.
2. Assign the story to the configured Devin Jira identity in the assignee picker to start the session using the [native Jira integration](https://docs.devin.ai/integrations/jira). RCCL is mapped to the **Royal Caribbean Demo** Devin org. Use the single assignment event; don't also add a trigger label or manually start another session.
3. Show Devin turn the spec into a plan, implement the UI + APIs + tests, and open a feature PR with screenshots. Review the diffs and checks with Devin Review, then show the human merge/release gate and the post-release smoke test. Do not auto-merge or deploy as part of the demo.

## On-call: checkout break

The separate checkout incident uses the regular On-Call Slack responder path, with independent Sentry error capture and Datadog telemetry. It does not start work on the greenfield story or require editing the new feature surface.

### Local rehearsal (Mac or Linux)

From the repository root with Node.js 22 or later:

```sh
npm ci
env -i PATH="$PATH" HOME="$HOME" DD_TRACE_ENABLED=false PORT=3101 npm start
```

Open [http://localhost:3101/oncall/c/8ec31d7a](http://localhost:3101/oncall/c/8ec31d7a) in your browser.

1. Choose **My Trips** (or **Manage Reservation** from the home page).
2. On **Eastern Caribbean & Perfect Day · Icon of the Seas**, reservation **RC-482711**, choose **Plan My Cruise**.
3. Open **Dining** and choose **Add to Cart** on **Unlimited Dining Package**.
4. Enable **Apply Crown & Anchor pricing** for the Diamond Plus booking, then choose **Confirm Add-On**. The request returns HTTP 500 / `RCL-PRC-500`. The page keeps the package and shows the no-payment message and request reference.
5. For the control, uncheck **Apply Crown & Anchor pricing** and confirm the same package at **$559.86**. The Icon sailing’s per-guest **Coco Beach Club Day Pass** succeeds with loyalty pricing, as does the per-night package on the Diamond-tier Utopia sailing.

### Telemetry

The skin reroutes checkout to `POST /api/oncall/cruiseplanner/checkout`. HTTP 500 triggers the standard `POST /api/oncall/trigger/cruiseplanner` card in the Slack channel configured by `SLACK_ONCALL_ALERTS_CHANNEL_ID` (normally #oncall-alerts). Successful checkouts do not request an alert. Repeat alerts use normal On-Call grouping; the card is independent of Sentry and Datadog delivery. As with other Slack responder skins, the app does not start a separate Devin session for this skin.

Set the process's `SENTRY_DSN_RCCL_WEB` to the provisioned Client Key (DSN) for **devin-gtm / rccl-web** (project **4512567785226240**) to enable RCCL checkout error events. This does not change the shared app's `SENTRY_DSN`: the checkout will not send to an unrelated project. An isolated RCCL-only process that already sets `SENTRY_DSN` to rccl-web still works, but do not set the shared app's global DSN to rccl-web. To test with a local Sentry envelope receiver instead:

```sh
env -i PATH="$PATH" HOME="$HOME" DD_TRACE_ENABLED=false PORT=3101 \
  SENTRY_DSN_RCCL_WEB=http://public@127.0.0.1:9999/4512567785226240 npm start
```

The local receiver should accept `POST /api/4512567785226240/envelope/`. On-Call checkout also records Datadog success/failure and latency metrics under `demo.cruiseplanner.checkout` when DogStatsD is available. The skin does not declare a Datadog incident. If rccl-web has a separate Sentry-to-Slack rule, that external rule can generate an additional notification; it is not the native On-Call card.

The planted defect is an incomplete tier-key migration: the booking system sends `DIAMOND_PLUS`, while only the per-night pricing table still uses `DIAMONDPLUS`. The checkout endpoint catches the resulting TypeError in `applyMemberPricing` and records the booking ID, ship, tier, add-on, pricing basis and request ID on the Sentry event.

## Guest experience references

- [Royal Caribbean home](https://www.royalcaribbean.com/) — Find a cruise filters, Caribbean sailings and Perfect Day at CocoCay.
- [Manage reservation](https://www.royalcaribbean.com/reservation/dashboard) and [post-booking purchases FAQ](https://www.royalcaribbean.com/faq/questions/add-purchases-after-booking) — reservation handoff into Cruise Planner.
- [My Royal Cruise](https://www.royalcaribbean.com/gbr/en/booked) and [Cruise Planner FAQs](https://www.royalcaribbean.com/faq/topics/cruise-planner) — shore excursions and specialty dining. The checkout discount is a fictional demo promotion, not a representation of actual Crown & Anchor benefits.
- Photography and wordmark are from Royal Caribbean’s public [asset library](https://assets.dm.rccl.com/), served locally so the flow does not depend on third-party image requests. Barlow Condensed is used under its bundled SIL Open Font License.
