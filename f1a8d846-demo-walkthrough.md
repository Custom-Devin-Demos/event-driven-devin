# Ubisoft Help — Rayman Legends Retold "Submit request" on-call demo (`f1a8d846`)

Native On-Call skin modelled on the public Ubisoft Help game page for Rayman Legends Retold (ubisoft.com/en-us/help/game/rayman-legends-retold) and its Contact Us flow. Synthetic account and cases; generated photos; not affiliated with Ubisoft.

## URLs

- `/oncall/c/f1a8d846`, `/f1a8d846`, `/ubisoft-help`, `/rayman-help` (add `#contact` to open the contact form directly)
- API: `POST /api/oncall/supportcase/cases` (the page posts to `/api/f1a8d846/cases`; the on-call shim reroutes it)

## Flow

1. Open `/ubisoft-help`. The Rayman Legends Retold Help page shows the topic cards, popular articles and **Can't find what you're looking for? → CONTACT US**.
2. **Planted failure:** CONTACT US → game is Rayman Legends Retold → category **Purchases and Subscriptions** → subcategory **Missing content or bonus items** (platform, subject and description prefill) → **SUBMIT REQUEST** → HTTP 500, "We couldn't open your case right now. Please try again later." with an error reference. The 500 posts the alert card `5xx rate — Ubisoft Help: Submit request` to `#oncall-alerts` through SRE Bot (`alertDestination: 'slack'`, no `devinSession.auto`); the channel's Demo Alert Responder starts Devin On-Call from the card, which carries the skin's `devinSession.promptAppendix`.
3. **Healthy path:** category **Information and Troubleshooting** → **Crash or performance issue** → SUBMIT REQUEST → "Your case has been opened" with an 8-digit case number, the queue's reply window and date. Purchase cases for the other games (e.g. Rainbow Six Siege) also open.

Root cause (for the responder to find, do not fix in the demo branch): the helpdesk-routing@2026.12.02 sync keyed Rayman Legends Retold's purchases queue as `purchase` instead of `purchases`, so the case routing lookup is undefined and reading `slaHours` throws.

Rehearse with `?reports=off` so no alert or session fires.
