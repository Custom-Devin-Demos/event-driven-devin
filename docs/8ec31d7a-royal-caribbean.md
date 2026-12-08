# Royal Caribbean — Cruise Planner incident demo

This unlisted `!client_demo` vertical is available at `/royal-caribbean` (also `/rccl` or `/8ec31d7a`). All guest, reservation, pricing and confirmation data is synthetic. No live reservation, payment, or Royal Caribbean API is used.

## Local rehearsal (Mac or Linux)

From the repository root with Node.js 22 or later:

```sh
npm ci
DD_TRACE_ENABLED=false PORT=3101 SENTRY_DSN= npm start
```

Open [http://localhost:3101/royal-caribbean](http://localhost:3101/royal-caribbean) on your Mac (or Linux browser).

1. Choose **My Trips** (or **Manage Reservation** from the home page).
2. On **Eastern Caribbean & Perfect Day · Icon of the Seas**, reservation **RC-482711**, choose **Plan My Cruise**.
3. Open **Dining** and choose **Add to Cart** on **Unlimited Dining Package**.
4. Enable **Apply Crown & Anchor pricing** for the Diamond Plus booking, then choose **Confirm Add-On**. The request returns HTTP 500 / `RCL-PRC-500`. The page keeps the package and shows the no-payment message and request reference.
5. For the control, uncheck **Apply Crown & Anchor pricing** and confirm the same package at **$559.86**. The Icon sailing’s per-guest **Coco Beach Club Day Pass** succeeds with loyalty pricing, as does the per-night package on the Diamond-tier Utopia sailing.

## Telemetry

Leave `SENTRY_DSN` empty for a local rehearsal without reporting. To capture an event locally, point it at a local Sentry envelope receiver (for example, `http://public@127.0.0.1:9999/1` for a receiver accepting `POST /api/1/envelope/`).

For an on-call rehearsal, set `RCCL_WEB_DSN` in your shell to the provisioned Client Key (DSN) for **devin-gtm / rccl-web** (project **4512567785226240**), then start an isolated copy of the app:

```sh
: "${RCCL_WEB_DSN:?Set the rccl-web DSN first}"
DD_TRACE_ENABLED=false PORT=3101 SENTRY_DSN="$RCCL_WEB_DSN" \
  SENTRY_ENVIRONMENT=rccl-demo SENTRY_TRACES_SAMPLE_RATE=0 npm start
```

Follow the steps above once, then look for the issue in `rccl-web` and its configured alert in `#oncall-demo`. Don't set this DSN as the shared app's default: the common Sentry SDK would send other verticals' errors to the RCCL project. This vertical has no direct Slack, Jira, Datadog, or Devin automation calls.

The planted defect is an incomplete tier-key migration: the booking system sends `DIAMOND_PLUS`, while only the per-night pricing table still uses `DIAMONDPLUS`. The checkout endpoint catches the resulting TypeError in `applyMemberPricing` and records the booking ID, ship, tier, add-on, pricing basis and request ID on the Sentry event.

## Guest experience references

- [Royal Caribbean home](https://www.royalcaribbean.com/) — Find a cruise filters, Caribbean sailings and Perfect Day at CocoCay.
- [Manage reservation](https://www.royalcaribbean.com/reservation/dashboard) and [post-booking purchases FAQ](https://www.royalcaribbean.com/faq/questions/add-purchases-after-booking) — reservation handoff into Cruise Planner.
- [My Royal Cruise](https://www.royalcaribbean.com/gbr/en/booked) and [Cruise Planner FAQs](https://www.royalcaribbean.com/faq/topics/cruise-planner) — shore excursions and specialty dining. The checkout discount is a fictional demo promotion, not a representation of actual Crown & Anchor benefits.
