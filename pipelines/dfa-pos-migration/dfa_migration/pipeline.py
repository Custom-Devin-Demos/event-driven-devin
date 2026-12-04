"""Field map -> conversion -> test load -> reconciliation -> report, for one rollout."""
import csv
import json
import re
from datetime import datetime, timezone
from pathlib import Path

from .adapters import get_adapter
from .checks import FAIL, WARN, Context, run_checks
from .config import REPO_ROOT, load_rollout
from .convert import convert
from .load import test_load
from .report import render_report


def _write_csv(path, rows, fields):
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)


def run(rollout_path, out_root=None):
    rollout = load_rollout(rollout_path)
    if not re.fullmatch(r"[A-Za-z0-9_-]+", rollout.rollout):
        raise ValueError(f"rollout id must be letters, digits, '-' or '_': {rollout.rollout!r}")
    out = Path(out_root or REPO_ROOT / "out") / rollout.rollout
    out.mkdir(parents=True, exist_ok=True)
    for stale in [*out.glob("load_*.csv"), *(out / n for n in ("target_pos.sqlite", "reconciliation.json", "exceptions.csv",
                                                               "conversion_log.csv", "load_rejects.csv", "report.html"))]:
        stale.unlink(missing_ok=True)

    conversion = convert(rollout)
    conn, loaded, rejects = test_load(conversion, out / "target_pos.sqlite")
    source = get_adapter(rollout.source_adapter)(rollout)
    results = run_checks(Context(rollout, source, conn, conversion, rejects), rollout.checks)
    conn.close()

    failed = [r for r in results if r.status == FAIL]
    summary = {
        "rollout": rollout.rollout,
        "name": rollout.name,
        "source_system": rollout.source_system,
        "target_system": rollout.target_system,
        "field_map": str(rollout.field_map_path.relative_to(REPO_ROOT)),
        "field_map_version": rollout.field_map.get("version"),
        "stores": rollout.stores,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "ready_for_cutover": not failed,
        "source_rows": conversion.source_counts,
        "converted": {k: len(v) for k, v in conversion.rows.items()},
        "loaded": loaded,
        "load_rejects": len(rejects),
        "conversion_errors": sum(1 for e in conversion.log if e["severity"] == "error"),
        "conversion_warnings": sum(1 for e in conversion.log if e["severity"] == "warning"),
        "checks": [{**r.__dict__, "exceptions": r.exceptions} for r in results],
        "counts": {"fail": len(failed), "warn": sum(1 for r in results if r.status == WARN),
                   "pass": sum(1 for r in results if r.status == "PASS"),
                   "exceptions": sum(len(r.exceptions) for r in results if r.status == FAIL)},
    }

    (out / "reconciliation.json").write_text(json.dumps(summary, indent=2, default=str))
    _write_csv(out / "exceptions.csv",
               [{"check": r.name, "status": r.status, **e} for r in results for e in r.exceptions],
               ["check", "status", "key", "store", "detail", "source", "target"])
    _write_csv(out / "conversion_log.csv", conversion.log, ["entity", "source_key", "severity", "reason"])
    _write_csv(out / "load_rejects.csv", rejects, ["entity", "key", "reason"])
    for entity, spec in rollout.field_map["entities"].items():
        _write_csv(out / f"load_{entity}.csv", conversion.rows.get(entity, []), list(spec["fields"]))
    (out / "report.html").write_text(render_report(summary, rollout.field_map, conversion.rows, rejects), encoding="utf-8")
    return summary, out
