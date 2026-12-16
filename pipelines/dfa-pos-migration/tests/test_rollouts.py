import json

import pytest

from dfa_migration.checks import CHECKS
from dfa_migration.pipeline import run


def statuses(summary):
    return {c["name"]: c["status"] for c in summary["checks"]}


@pytest.fixture(scope="module")
def mia(tmp_path_factory):
    return run("rollouts/mia-airport.yaml", tmp_path_factory.mktemp("out"))


def test_mia_is_blocked_by_seeded_data_issues(mia):
    summary, _ = mia
    assert not summary["ready_for_cutover"]
    assert statuses(summary) == {
        "store_coverage": "PASS", "item_count": "FAIL", "price_count_by_store": "FAIL", "price_match": "FAIL",
        "missing_prices": "FAIL", "invalid_prices": "FAIL", "duplicate_barcodes": "FAIL",
        "duplicate_source_keys": "FAIL", "description_truncation": "WARN",
    }
    checks = {c["name"]: c for c in summary["checks"]}
    assert checks["item_count"]["source_count"] == 482 and checks["item_count"]["target_count"] == 477
    assert all("department" in e["detail"] for e in checks["item_count"]["exceptions"])
    assert len(checks["price_match"]["exceptions"]) == 6
    assert len(checks["duplicate_barcodes"]["exceptions"]) == 3


def test_mia_writes_report_and_exception_files(mia):
    summary, out = mia
    for name in ["report.html", "exceptions.csv", "conversion_log.csv", "load_rejects.csv", "reconciliation.json",
                 "target_pos.sqlite", "load_item.csv", "load_item_price.csv"]:
        assert (out / name).exists(), name
    assert "NOT READY FOR CUTOVER" in (out / "report.html").read_text()
    assert json.loads((out / "reconciliation.json").read_text())["counts"]["fail"] == 7


def test_same_map_and_checks_pass_on_a_clean_store_group(tmp_path):
    summary, _ = run("rollouts/texas-border.yaml", tmp_path)
    assert summary["ready_for_cutover"]
    assert {c["name"] for c in summary["checks"]} == set(CHECKS)


def test_diebold_nixdorf_adapter_reads_california_export():
    from dfa_migration.adapters import get_adapter
    from dfa_migration.config import REPO_ROOT, Rollout

    rollout = Rollout("california-dn", "California", "Diebold Nixdorf", "diebold_nixdorf",
                      REPO_ROOT / "data/source/california-dn", "utf-8", REPO_ROOT, ["4101", "4102", "4203"])
    source = get_adapter("diebold_nixdorf")(rollout)
    assert sorted(source.stores) == ["4101", "4102", "4203"]
    assert len(source.items) == 260 and len(source.prices) == 780


def test_unquoted_store_ids_are_read_as_strings(tmp_path):
    from dfa_migration.config import load_rollout

    text = open("rollouts/texas-border.yaml").read()
    path = tmp_path / "numeric.yaml"
    path.write_text(text + "\nstores: [4101, 4102]\n")
    assert load_rollout(path).stores == ["4101", "4102"]
