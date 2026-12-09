# Line Ops — LEAP final-assembly pulse line on-call demo (`a454f53d`)

Native On-Call skin: the Line Ops board operators and supervisors use on a LEAP engine final-assembly pulse line (Line 2 · LEAP-1B for 737 MAX, Line 1 · LEAP-1A for A320neo family; 7 stations, 6 h takt). Synthetic engine serials and line data; not affiliated with GE Aerospace.

## URLs

- `/oncall/c/a454f53d`, `/a454f53d`, `/line-ops`, `/line-ops/andon`
- API: `GET /api/oncall/linepulse/lines`, `POST /api/oncall/linepulse/pulse` (the page posts to `/api/a454f53d/pulse`; the on-call shim reroutes it)

## Flow

1. Open `/line-ops`. Line 2 (LEAP-1B) is selected: KPIs (status RUNNING, pulse 1,482, shipped vs plan), the 7 stations with the engine (ESN) in each, and the line events feed.
2. **Planted failure:** click **Pulse line** on Line 2 → HTTP 500. The board goes **LINE DOWN** (red banner with the request reference, stations Held, downtime clock running). The 500 posts the alert card `5xx rate — GE Aerospace Line Ops: Pulse line` to the On-Call Teams channel (`alertDestination: 'teams'` + `teamsAlerts`, via `ONCALL_TEAMS_WEBHOOK_URL`; without that webhook it falls back to #oncall-alerts). The card carries the skin's `devinSession.promptAppendix` for the Teams on-call responder, which starts the investigation.
3. **Healthy path:** switch to Line 1 (LEAP-1A) → **Pulse line** → pulse 2,118 is released, every engine moves one station (ESN 598-231 to test cell, 598-238 loaded at ST10) and each bolting station shows its torque program.
4. After Devin's fix PR is merged and deployed, Line 2 pulses and the andon clears ("get the line back up").

Root cause (for the responder to find, do not fix in the demo branch): the tooling-sync torque program import keyed the ST30 (HPT module install) program for LEAP-1B as `LEAP-1B28` (a thrust rating) instead of the engine model `LEAP-1B`, so the program lookup for Line 2 is undefined and loading station programs throws a `TypeError`.
