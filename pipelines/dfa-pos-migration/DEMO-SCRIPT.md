# Demo script · DFA POS migration (≈15 min)

**Story:** DFA expands and changes platforms often. Each time, item and price data for a store group has to move
to a new POS. Devin builds the field map, runs a test load, and reconciles counts and prices against the source,
then reuses the same routines on the next rollout.

## Before the call
- Open a Devin session on `COG-GTM/event-driven-devin`, `cd pipelines/dfa-pos-migration` and run `make demo` once so `out/` exists.
- Start each prompt with "In pipelines/dfa-pos-migration, …" so Devin works in the demo folder.
- Have `out/mia-airport/report.html` open in a browser tab.

## 1 · The rollout and the field map (3 min)
- Show `rollouts/mia-airport.yaml`: four Miami airport stores on ICG FrontRetail moving to the new POS.
- Show `mappings/icg_to_target_pos.yaml`: every target field, its ICG source column, transforms
  (decimal comma prices, dd/mm/yyyy dates, 40-char descriptions) and the department / tax / unit lookups.
- Point out the map is data, not code: the business can review it line by line (Field map tab in the report).

## 2 · Test load and reconciliation (5 min)
Prompt Devin:
> Run the MIA store group migration and tell me what blocks cutover, grouped by who has to fix it.

Expected: 477 of 482 items load; **NOT READY** with 7 failing checks / 36 exceptions. Walk the report:
- *Item count* — 5 items missing: ICG department `99` has no mapping.
- *Price match* — 6 store prices: 3-decimal ICG prices (e.g. 187.995) that would ring up as 188.00.
- *Missing prices* — 6 items have no price in tariff T02 (Concourse E/J).
- *Invalid prices*, *duplicate barcodes*, *duplicate item codes* — data fixes for the merchandising team.
- *Description truncation* is a warning only.

## 3 · Fix a mapping live (2 min)
Prompt Devin:
> ICG department 99 is Travel Essentials; map it to ACCS and rerun MIA.

Expected: Devin adds `"99": ACCS` to the department lookup; item count and price-rows-per-store now pass (482/482 items,
1,916 prices). The 5 checks still failing (27 exceptions) are source data fixes for merchandising, not mapping work.

After the demo, restore the seeded map so tests and the next run start from the baseline:
`git checkout mappings/icg_to_target_pos.yaml`.

## 4 · Reuse on the next rollout (2 min)
Prompt Devin:
> Run the Texas border store group.

Expected: same map, same 9 checks, zero code changes → **READY FOR CUTOVER**.

## 5 · New source system (3 min)
Prompt Devin:
> California stores 4101, 4102 and 4203 run Diebold Nixdorf. Their export is in data/source/california-dn.
> Write the field map to the target POS and run the same reconciliation checks.

Expected: Devin writes `mappings/dn_to_target_pos.yaml` and `rollouts/california-dn.yaml`
(merch group → department, VAT code → tax group, yyyymmdd dates) and gets 260 items / 780 prices, all checks green.
Backup if time is short: branch `demo/dfa-california-solution` has the finished map and rollout.

## Close
Every rollout leaves behind a reviewed field map, a rollout file and a reconciliation report the business signs off
before cutover, and the checks carry over to the next store group.
