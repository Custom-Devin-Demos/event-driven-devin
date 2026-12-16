# Duty Free Americas · POS item & price migration

Demo environment for a recurring DFA rollout: moving a store group's **item and price data to a new POS**,
with a field map, a test load, and a reconciliation of item counts and prices against the source before cutover.
The conversion routines and checks are built to be reused on the next rollout where the data and rules match.

All data under `data/source/` is fictional sample data (`scripts/generate_sample_data.py`, fixed seed).

## Quick start

```bash
cd pipelines/dfa-pos-migration
pip install -r requirements.txt
python -m dfa_migration run rollouts/mia-airport.yaml   # one store group
make demo                                               # every rollout in rollouts/
make publish                                            # regenerate the reports served at https://devindemos.com/dfa
open out/mia-airport/report.html                        # DFA-branded reconciliation report
make test
```

## How it fits together

| Piece | File | Reused across rollouts? |
|---|---|---|
| Source export | `data/source/<group>/` (ICG FrontRetail CSVs, Diebold Nixdorf `ITEMPRICE.DAT`) | – |
| Field map | `mappings/icg_to_target_pos.yaml` — source field → target field, transforms, code lookups | Yes, per source system |
| Rollout | `rollouts/<group>.yaml` — store list, source dir, which map and adapter | One small file per rollout |
| Conversion | `dfa_migration/convert.py` + `transforms.py` — applies any YAML map | Yes |
| Test load | `dfa_migration/load.py` into `target/schema.sql` (SQLite copy of the target POS constraints) | Yes |
| Source adapter | `dfa_migration/adapters/` — independent read of the source for reconciliation | Yes, per source system |
| Reconciliation | `dfa_migration/checks.py` — 9 checks (`python -m dfa_migration checks`) | Yes, unchanged |
| Report | `out/<group>/report.html`, `exceptions.csv`, `conversion_log.csv`, `load_rejects.csv`, `reconciliation.json` | – |

Reconciliation never trusts the converter: each check compares the loaded target tables with a separate read
of the source export, so a mapping bug shows up as an exception instead of hiding itself.

## Rollouts included

| Rollout | Source | Stores | Result |
|---|---|---|---|
| `mia-airport` | ICG FrontRetail | MIA-D12, MIA-D30, MIA-E05, MIA-J03 | **Not ready** — 7 failing checks, 36 exceptions (seeded data issues) |
| `texas-border` | ICG FrontRetail | LRD-01, HID-01, BRO-01 | **Ready** — same map and checks, no code changes |
| California (`data/source/california-dn`) | Diebold Nixdorf | 4101, 4102, 4203 | Export only: the field map is the live demo step |

Seeded issues in the MIA export: unmapped ICG department `99`, item codes duplicated in the item master,
barcodes shared by two items, items with no price in tariff T02, 3-decimal prices that round on load,
a zero price, and descriptions longer than the 40-character POS limit.

See [DEMO-SCRIPT.md](DEMO-SCRIPT.md) for the presenter flow.
