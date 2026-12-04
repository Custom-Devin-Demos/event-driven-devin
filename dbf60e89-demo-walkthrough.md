# SLB Log Interpretation Charts — Evaluate zone on-call demo (`dbf60e89`)

Interactive edition of the public slb.com resource-library page **Log Interpretation Charts**
(https://www.slb.com/resource-library/book/log-interpretation-charts), recreated with the page's own CSS, SLB Sans
fonts, icons and imagery under `app/public/verticals/dbf60e89/`. The premium-gated book listing is extended into an
"Openhole zone evaluation" calculator that chains the chartbook's openhole charts. Not a real SLB site.

- URL: `/slb-log-charts` (also `/log-interpretation-charts`, `/dbf60e89` and `/oncall/c/dbf60e89`), unlisted
- Frontend: `app/public/verticals/dbf60e89.html`
- API: page calls `POST /api/dbf60e89/evaluate`; the on-call shim reroutes it to `POST /api/oncall/loginterp/evaluate`
- Backend: `app/services/oncall-verticals/loginterp.js`
- Alerts: Microsoft Teams (`teamsAlerts`, `alertDestination: 'teams'`, `ONCALL_TEAMS_WEBHOOK_URL`) on HTTP 500 only; the app
  starts no session for Teams-only alerts, so the Teams channel responder (the same one the Boeing AOG skin uses) must be
  on that channel to start the investigation

## Charts chained

| Step | Chart | Output |
|------|-------|--------|
| 1 | Gen-6 | Formation temperature from surface temperature, BHT, TD and formation depth (linear gradient) |
| 2 | Gen-9 | Rmf at formation temperature (Arps: R2 = R1 (T1 + c) / (T2 + c), c = 6.77 °F or 21.5 °C) |
| 3 | SP-1 | Rmfe, electrochemical coefficient K and Rwe = Rmfe / 10^(-SSP/K) |
| 4 | SP-2 | Rw from Rwe |
| 5 | Archie | Sw = (a Rw / (φ^m Rt))^(1/n), Shc = 1 − Sw |
| 5b | Simandoux (optional, shaly sand) | Solves 1/Rt = (φ^m / (a Rw)) Sw^n + (Vsh / Rsh) Sw for Sw; equals Archie at Vsh = 0 |

## Demo flow

1. Open `/slb-log-charts`. The calculator is pre-filled for a North Sea well in metric units:
   Brage A-14, Ness Fm, surface 4 °C, BHT 110 °C at TD 3,100 m, formation 2,650 m, Rmf 0.9 ohm·m at 20 °C,
   SSP −90 mV, Rt 20 ohm·m, φ 22 p.u., a = 1, m = 2, n = 2.
2. Click **Evaluate zone**. It fails immediately with "We couldn't evaluate this zone. Please try again later." (HTTP 500).
   The shim posts the Teams alert ("5xx rate — SLB Log Interpretation Charts: Evaluate zone") and the Teams channel
   responder starts the Devin investigation.
3. Healthy path: switch **Unit system** to English (°F, ft). The inputs convert in place (39.2 °F, 230 °F, 10,171 ft,
   8,694 ft, 68 °F). **Evaluate zone** returns Tf ≈ 202 °F, Rw ≈ 0.051 ohm·m and Sw ≈ 23 % (Hydrocarbon-bearing).
4. Shaly sand: set **Saturation model** to Simandoux (in the Archie fieldset); Vsh (0–0.6 v/v) and Rsh (ohm·m) appear.
   With Vsh 0.2 and Rsh 2.5 ohm·m, Chart results shows Archie Sw 23 % and Simandoux Sw ≈ 19 %; the gauge, Shc and
   interpretation follow the selected model. With Rt 4, Vsh 0.3, Rsh 2 the call flips from Transition (Archie ≈ 51 %)
   to Hydrocarbon-bearing (Simandoux ≈ 44 %).

## Planted defect (keep it)

`CHART_CONSTANTS` comes from the simulated `chartbook-sync@2026.12.02` chart constants import, which stored the metric
row under `DEGC` instead of `degC`. The metric unit system asks for `degC`, so `CHART_CONSTANTS[tempUnit]` is
`undefined` and reading `arpsOffset` throws `TypeError: Cannot read properties of undefined (reading 'arpsOffset')`.

Expected fix: restore the `degC` key (and make the constants lookup fail loudly with a clear error instead of a
TypeError), so the metric evaluation returns the same Sw as the English one for the same zone.

## Jira demo (feature build)

Jira story MP-89 added the Simandoux shaly-sand water saturation model (model picker, Vsh and Rsh inputs, Simandoux Sw
beside Archie Sw). API: `POST /api/oncall/loginterp/evaluate` takes optional `saturationModel` (`archie` default,
`simandoux`) and, for Simandoux, `vsh` (0–0.6) and `rsh` (0.1–200 ohm·m); invalid values return 400 with `field`.
Responses add `saturationModel` and `archieSw`, plus `simandouxSw`, `vsh` and `rsh` for Simandoux; `sw`, `hydrocarbonSaturation` and
`interpretation` use the selected model. The metric-units failure is unchanged.

## Local testing without alerts

Run the server with an empty environment (`env -i PATH="$PATH" HOME="$HOME" PORT=3111 node app/server.js`) and abort
`/api/oncall/trigger/**` requests in the browser so no Teams or Devin alert is sent.
