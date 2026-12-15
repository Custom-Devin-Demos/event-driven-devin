Built from COG-GTM/cogbeauty-app `web/` at the head of PR #6 ("notify me when a slot opens", commit `b34b2bf`) as a static Vite bundle with base `/ulta-salon/`. No backend.

How this copy differs from the repo (hosted demo only; cogbeauty-app itself is unchanged):
- **Demo mode for slot alerts**: `web/src/slotAlerts.js` is swapped at build time for `scripts/ulta-salon-demo/slotAlerts.js`, an in-browser fake of `services/slot-alerts`. Turning on "Notify me" creates a watch; about 4 s later a CANCELLATION opens a matching slot (`fixtures/slot_opened.json`, else a matching `fixtures/slots.json` slot) using the same matching and alert text as the service, in store time. The watch card flips to "Slot opened … Alert sent" and a toast shows the push alert. Polling is 1 s instead of 3 s. No requests to `/api/slot-alerts` or notify.
- **Book**: the slot-list Book buttons, the alert card Book button and the toast Book button open a confirmation (stylist, service, store, date and time in store time, deposit) and "Confirm booking" shows a "Booked" state (`fixtures/slot_alert.json` booking ID for the alert slot). Nothing is stored; state resets on reload.
- The disclaimer banner and Ulta styling are unchanged.

Rebuild (do not edit the bundle by hand): check out the wanted cogbeauty-app ref, then from this repo run
`scripts/ulta-salon-demo/build.sh <path-to-cogbeauty-app>`
It copies `scripts/ulta-salon-demo/` into `web/.demo` (removed afterwards), builds with `.demo/vite.config.js` and replaces this folder's contents (keeps this README). The build fails if the source lines the demo patches have changed.
