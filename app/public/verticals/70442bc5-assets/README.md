# Pontera — Connect a workplace retirement account assets

Source: https://www.pontera.com/ and https://www.pontera.com/solutions/savers (December 2026). The page reproduces the pontera.com layout (light header, lavender announcement bar, three hero tiles with a 401(k) area chart between two photos over a peach-to-orange gradient, serif headlines, partner strip, advisor cards, saver photo strip, "Better retirement, built together" tabs, advisor dashboard on a laptop, trust badges, footer) and adds the saver "connect your account" flow.

| File | Origin |
|------|--------|
| `logo-mark.svg` | Drawn for the mock (not the Pontera logo) |
| `img/*.jpg` | AI-generated photos made for the mock: no Pontera photography, customers or logos |
| Account preview | `img/acct-<accountTypeId>.jpg`: one generated photo per account type, so the preview follows the selection |
| `SourceSerif4-Medium.woff2` | Source Serif 4 (SIL OFL), stand-in for the site's serif |
| `inter-*.woff2` | Copied from `assets/6f38d771/fonts` (stand-in for the site's sans) |

Partner names, advisors, savers, balances, invite codes and trading rules are fixtures. No original site scripts, images or analytics are included. All trademarks remain the property of their owners. Unlisted; nothing reaches Pontera.

## Incident flow

1. Open `/pontera` and click **Connect your account** (or go straight to `/pontera#connect`).
2. Keep the pre-selected **Thrift Savings Plan (TSP)**, press **Continue**, confirm the advisor, press **Continue**.
3. Tick the authorization box and press **Authorize connection**. The API returns HTTP 500 `PNT-CNX-5021` / `TypeError: Cannot read properties of undefined (reading 'maxTradesPerMonth')` and the page shows the failure panel with the connection reference.
4. Pick 401(k), 403(b) or 457(b) and the same connection succeeds with the balance, allocation and trading rules.
5. Root cause: `tradingPolicy` reads `TRADING_POLICIES[accountType.id]`, which has no `tsp` row, and never applies the recordkeeper rule in `RECORDKEEPER_POLICIES.frtib` (two interfund transfers per month, then G Fund only).
6. The service captures Sentry telemetry and invokes the instant alert/session flow (one alert per `PONTERA_ALERT_COOLDOWN_MS`, default 60 s). `?reports=off` keeps the failure without alerting.
