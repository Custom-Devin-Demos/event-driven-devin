"""Publish the presenter reports to app/public/verticals/dfa-pos-migration (served at /dfa).

Runs Miami as seeded, Miami with ICG department 99 mapped to ACCS (the live fix from DEMO-SCRIPT.md),
and Texas, then writes a DFA-branded index linking the three.
"""
import shutil
import sys
from html import escape
from pathlib import Path

import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dfa_migration.config import REPO_ROOT  # noqa: E402
from dfa_migration.pipeline import run  # noqa: E402
from dfa_migration.report import CSS  # noqa: E402

DEST = REPO_ROOT.parents[1] / "app" / "public" / "verticals" / "dfa-pos-migration"

STEPS = [
    ("mia-airport", "1 · Miami store group, first test load", "Seeded ICG export as-is: the checks block cutover."),
    ("mia-airport-fixed", "2 · Miami after the department 99 mapping fix", "ICG department 99 mapped to ACCS; count checks now pass and the rest is source data to fix."),
    ("texas-border", "3 · Texas border store group", "Same field map, same nine checks, zero code changes."),
]


def _fixed_rollout(tmp):
    tmp.mkdir(exist_ok=True)
    rollout = yaml.safe_load((REPO_ROOT / "rollouts/mia-airport.yaml").read_text())
    field_map = yaml.safe_load((REPO_ROOT / rollout["field_map"]).read_text())
    if "99" in field_map["lookups"]["department"]:
        sys.exit(f"{rollout['field_map']} already maps department 99; restore the seeded map first (see DEMO-SCRIPT.md)")
    field_map["lookups"]["department"]["99"] = "ACCS"
    (tmp / "icg_to_target_pos.dept99.yaml").write_text(yaml.safe_dump(field_map, sort_keys=False))
    rollout.update(rollout="mia-airport-fixed", name=rollout["name"] + " (after department 99 mapping)",
                   field_map=str(tmp / "icg_to_target_pos.dept99.yaml"))
    (tmp / "mia-airport-fixed.yaml").write_text(yaml.safe_dump(rollout, sort_keys=False))
    return tmp / "mia-airport-fixed.yaml"


def main():
    shutil.rmtree(DEST, ignore_errors=True)
    summaries = {}
    rollouts = [REPO_ROOT / "rollouts/mia-airport.yaml", _fixed_rollout(REPO_ROOT / "out"), REPO_ROOT / "rollouts/texas-border.yaml"]
    for path in rollouts:
        summary, out = run(path, DEST)
        (Path(out) / "target_pos.sqlite").unlink()
        summaries[summary["rollout"]] = summary
    cards = []
    for rid, title, blurb in STEPS:
        s = summaries[rid]
        ok = s["ready_for_cutover"]
        verdict = "READY FOR CUTOVER" if ok else f"NOT READY · {s['counts']['fail']} failing checks"
        cards.append(f'<a class="card" href="{rid}/report.html"><h2>{escape(title)}</h2><p>{escape(blurb)}</p>'
                     f'<span class="pill {"pass" if ok else "fail"}">{escape(verdict)}</span></a>')
    (DEST / "index.html").write_text(f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>DFA POS migration · Reconciliation reports</title>
<style>{CSS}
main{{max-width:960px;margin:32px auto;padding:0 24px}}.card{{display:block;background:#fff;border-radius:10px;padding:20px 24px;
margin-bottom:16px;color:inherit;text-decoration:none;border-left:5px solid var(--gold);box-shadow:0 1px 3px rgba(0,0,0,.08)}}
.card:hover{{box-shadow:0 3px 10px rgba(0,0,0,.15)}}.card h2{{margin:0 0 6px;font-size:18px;color:var(--navy)}}.card p{{margin:0 0 12px;color:var(--muted)}}
.pill{{display:inline-block;padding:3px 10px;border-radius:12px;color:#fff;font-size:12px;font-weight:700}}.pill.pass{{background:var(--pass)}}.pill.fail{{background:var(--fail)}}
</style></head><body><header><div class="brand"><div class="mark">DFA</div><div class="wordmark">DUTY FREE AMERICAS<small>POS MIGRATION · ITEM &amp; PRICE RECONCILIATION</small></div></div></header>
<main>{"".join(cards)}<p style="color:var(--muted)">Fictional sample data. Regenerate with <code>make publish</code> in pipelines/dfa-pos-migration.</p></main></body></html>
""", encoding="utf-8")
    print(f"Published {len(summaries)} reports to {DEST}")


if __name__ == "__main__":
    main()
