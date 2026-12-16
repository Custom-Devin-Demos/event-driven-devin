import argparse
import sys
from pathlib import Path

from .checks import CHECKS
from .config import REPO_ROOT
from .pipeline import run

COLORS = {"PASS": "\033[32m", "WARN": "\033[33m", "FAIL": "\033[31m"}
RESET = "\033[0m"


def _status(s, color):
    return f"{COLORS[s]}{s}{RESET}" if color else s


def cmd_run(args):
    color = sys.stdout.isatty()
    exit_code = 0
    for path in args.rollouts:
        summary, out = run(path, args.out)
        print(f"\nDuty Free Americas | {summary['name']}")
        print(f"{summary['source_system']} -> {summary['target_system']}  ·  field map {summary['field_map']} v{summary['field_map_version']}")
        print(f"Stores: {', '.join(summary['stores'])}")
        print(f"Test load: {summary['loaded']['item']} items, {summary['loaded']['item_barcode']} barcodes, "
              f"{summary['loaded']['item_price']} store prices  ({summary['load_rejects']} load rejects, "
              f"{summary['conversion_errors']} conversion errors)\n")
        for c in summary["checks"]:
            print(f"  {_status(c['status'], color):<{14 if color else 5}} {c['title']:<52} {c['summary']}")
        verdict = "READY FOR CUTOVER" if summary["ready_for_cutover"] else \
            f"NOT READY: {summary['counts']['fail']} failing checks, {summary['counts']['exceptions']} exceptions"
        print(f"\n  {verdict}")
        print(f"  Report: {Path(out, 'report.html').relative_to(REPO_ROOT) if Path(out).is_relative_to(REPO_ROOT) else out / 'report.html'}")
        if not summary["ready_for_cutover"]:
            exit_code = 1
    return exit_code if args.strict else 0


def cmd_checks(_args):
    for name, (title, _) in CHECKS.items():
        print(f"{name:<24} {title}")
    return 0


def main(argv=None):
    p = argparse.ArgumentParser(prog="dfa-migrate", description="DFA POS item & price migration toolkit")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="convert, test load and reconcile one or more rollouts")
    r.add_argument("rollouts", nargs="+")
    r.add_argument("--out", default=None, help="output directory (default: out/)")
    r.add_argument("--strict", action="store_true", help="exit 1 when a rollout is not ready for cutover")
    r.set_defaults(fn=cmd_run)
    c = sub.add_parser("checks", help="list the reusable reconciliation checks")
    c.set_defaults(fn=cmd_checks)
    args = p.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
