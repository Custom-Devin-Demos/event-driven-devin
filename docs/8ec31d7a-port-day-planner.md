# Build Port Day Planner in My Royal Cruise

As a guest with a confirmed reservation, I want to preview a realistic itinerary for a port day so I can plan activities around my ship’s schedule without committing to purchases.

## Scope

Build the feature from scratch in COG-GTM/event-driven-devin, vertical 8ec31d7a (`/oncall/c/8ec31d7a`). Create the feature branch from the merged RCCL vertical. Replace the Port Day Planner “Coming Soon” content in the existing Cruise Planner tab. Do not change the planted pricing break, telemetry, or any other vertical. Use synthetic data only; no AWS deployment, external services, authentication, live ship schedules, purchases, or forecasts in v1.

## Guest experience and acceptance criteria

- A guest opening the tab sees calls for their selected reservation, shown in ship time. Icon of the Seas has Perfect Day at CocoCay on day 3 (08:00 arrival, 16:30 all aboard) and Philipsburg on day 5 (08:30 arrival, 17:00 all aboard). Utopia of the Seas has Nassau on day 2 (08:00 arrival, 16:30 all aboard) and Perfect Day at CocoCay on day 3 (08:00 arrival, 16:30 all aboard).
- On selecting a port, show its schedule and selectable activity cards with duration, earliest start, latest finish and any synthetic price. Default to no selection. Let guests select activities in any order and choose “Preview My Day”.
- Show selected activities in chronological order with their time ranges and an explicit “Return to ship by” time (30 minutes before all aboard). If all selections cannot fit, show which activity could not be scheduled and let guests adjust selections without losing their other choices. A preview cannot reserve an excursion or change the cart.
- Use the existing navy, blue and gold planner styles. On desktop, use selection and preview columns; on mobile, stack them. Give loading, empty, error and conflict states clear copy and accessible status announcements. All selection actions must be keyboard operable.

## API contract

- GET /api/8ec31d7a/bookings/:bookingId/port-days returns { currency: "USD", portDays: [{ id, name, day, arrivalTime, allAboardTime, activities: [{ id, title, durationMinutes, earliestStart, latestFinish, priceCents }] }] }. Use 24-hour HH:mm strings in ship time, not the browser's time zone. Return 404 for an unknown booking; return 200 with an empty list for a known booking with no supported port days.
- POST /api/8ec31d7a/bookings/:bookingId/port-days/:portDayId/preview accepts { activityIds: string[] }. Return { returnBy, itinerary: [{ activityId, startsAt, endsAt }] } on success. Return 400 for empty, duplicate, malformed or unavailable activity IDs; 404 for an unknown booking/port-day pair; 422 with { code: "PORT_DAY_CONFLICT", activityId } when a selection cannot fit.
- Schedule deterministically in order of earliest start (tie-break by activity ID), starting no earlier than arrival. Allow 15 minutes between activities; each finish must fall on or before both its latest finish and the ship-return cutoff. Stop at the first conflict. Do not persist the preview or call checkout.

## Tests and delivery

- Add API tests for both sailings, a second reservation’s port ID rejected on the first, empty port days, invalid activities, deterministic ordering, a fitting boundary, and cutoff/transfer conflicts.
- Add a browser test for selecting a port, generating a preview and recovering from a conflict without losing selections. Check a narrow viewport and attach screenshots of the plan and conflict states to the PR.
- Run the targeted tests and lint, preserve the existing RCCL checkout regression, open a PR for human review, and bring in Devin Review. Merge and any deploy are human-gated; verify the feature via the same smoke test after an approved release. Do not auto-merge or deploy.
