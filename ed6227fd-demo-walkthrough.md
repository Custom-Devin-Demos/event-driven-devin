# Search Inventory: Reserve this vehicle (on-call skin `ed6227fd`)

Internal demo, not a real Chevrolet or General Motors site. The inventory, prices, incentives, dealers and shopper are representative or fictional. Public URLs leave out the customer name: `/reserve-online`, `/inventory-reserve`, `/oncall/c/ed6227fd`.

## Run it

1. Open `/reserve-online`. The page has the Chevrolet.com shopping header, filters and seven dealer stock units near ZIP **94103** (San Francisco).
2. **Planted failure:** on the **2027 Silverado EV 3LT** (stock 27SE48213), click **Reserve this vehicle**. The drawer is pre-filled for Jordan Lee at ZIP 94103. Click **Reserve for $500**. You get HTTP 500 and "We couldn't reserve this vehicle. Your deposit was not charged. Please try again." with a reference. The Silverado EV Trail Boss (27SE48877) fails the same way. On a live run this posts the on-call alert card to Microsoft Teams (`alertDestination: 'teams'`), where the Teams channel responder investigates from the card's notes. For a rehearsal with no alert, add `?reports=off`.
3. **Healthy paths:**
   - Change the drawer ZIP to **48226** (Detroit) and reserve. You get **Woodward Avenue Chevrolet**, MSRP $83,395, dealer discount −$1,250, Chevy EV Bonus Cash −$1,000, Michigan EV Charging Rebate −$750, estimated price **$80,395** and $79,895 due at the dealer.
   - At 94103, the Equinox EV reserves at $41,795, the Silverado 2500 HD at $70,120 and the Equinox at $35,745.

Root cause (for the responder to find; do not fix it in the demo branch): `incentive-feed@2026.12.09` added the California Clean Truck Rebate (`CA-CLEAN-TRUCK-2027`) with a flat `msrpCap` field. The incentive filter reads `program.limits.maxMsrp`, so `limits` is undefined for that program. That throws a `TypeError` for every Silverado EV priced in a California ZIP.

## Ticket to completion

The companion Jira story adds a trade-in estimate to the reservation summary. It must not change the planted California Silverado EV failure.

## Assets

The Chevrolet logo, Chevy Sans fonts and vehicle images are self-hosted under `app/public/verticals/ed6227fd/`. They come from archived public chevrolet.com pages.
