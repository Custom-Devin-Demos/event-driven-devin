"""Reusable pre-cutover reconciliation checks.

Every check compares the target POS test load with the source extract and returns a
CheckResult. Checks know nothing about a particular source system, so the same set runs
on every rollout; a rollout file can pick a subset by name.
"""
import re
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from decimal import Decimal

PASS, WARN, FAIL = "PASS", "WARN", "FAIL"
CHECKS = {}


@dataclass
class CheckResult:
    name: str
    title: str
    status: str
    source_count: int
    target_count: int
    summary: str
    exceptions: list = field(default_factory=list)   # dicts: key, store, detail, source, target


@dataclass
class Context:
    rollout: object
    source: object         # SourceExtract
    conn: object           # sqlite3 connection to the test load
    conversion: object     # ConversionResult
    rejects: list

    def reason_for(self, item_key):
        for r in self.rejects:
            if r["entity"] == "item" and r["key"] == item_key:
                return f"load reject: {r['reason']}"
        for entry in self.conversion.log:
            if entry["entity"] == "item" and entry["source_key"] == item_key and entry["severity"] == "error":
                return f"conversion: {entry['reason']}"
        return "not found in target"


def check(name, title):
    def register(fn):
        CHECKS[name] = (title, fn)
        return fn
    return register


def _target_prices(conn):
    return {(s, i): Decimal(p) / 100 for s, i, p in conn.execute("SELECT store_id, item_id, price_minor FROM item_price")}


@check("store_coverage", "Every store in the group exists in the target")
def store_coverage(ctx):
    target = {r[0] for r in ctx.conn.execute("SELECT store_id FROM store")}
    missing = [s for s in ctx.rollout.stores if s not in target]
    not_in_export = [s for s in ctx.rollout.stores if s not in ctx.source.stores]
    exc = [{"key": s, "store": s, "detail": "store missing in target"} for s in missing]
    exc += [{"key": s, "store": s, "detail": "store not present in source export"} for s in not_in_export]
    return CheckResult("store_coverage", CHECKS["store_coverage"][0], FAIL if exc else PASS,
                       len(ctx.rollout.stores), len(target), f"{len(target)} of {len(ctx.rollout.stores)} stores loaded", exc)


@check("item_count", "Item count matches source (in-scope items)")
def item_count(ctx):
    target = {r[0] for r in ctx.conn.execute("SELECT item_id FROM item")}
    source = set(ctx.source.items)
    exc = [{"key": k, "detail": ctx.reason_for(k), "source": ctx.source.items[k]["description"]} for k in sorted(source - target)]
    exc += [{"key": k, "detail": "in target but not in source scope"} for k in sorted(target - source)]
    summary = f"source {len(source)} / target {len(target)}"
    if source - target:
        summary += f", {len(source - target)} missing"
    if target - source:
        summary += f", {len(target - source)} unexpected"
    return CheckResult("item_count", CHECKS["item_count"][0], FAIL if exc else PASS, len(source), len(target), summary, exc)


@check("price_count_by_store", "Price rows per store match source")
def price_count_by_store(ctx):
    src, tgt = Counter(s for s, _ in ctx.source.prices), Counter(s for s, _ in _target_prices(ctx.conn))
    exc = [{"key": s, "store": s, "detail": f"source {src[s]} vs target {tgt[s]}", "source": src[s], "target": tgt[s]}
           for s in ctx.rollout.stores if src[s] != tgt[s]]
    return CheckResult("price_count_by_store", CHECKS["price_count_by_store"][0], FAIL if exc else PASS,
                       sum(src.values()), sum(tgt.values()),
                       f"{len(ctx.rollout.stores) - len(exc)} of {len(ctx.rollout.stores)} stores match", exc)


@check("price_match", "Store prices match source to the cent")
def price_match(ctx):
    tgt = _target_prices(ctx.conn)
    exc = []
    for (store, key), price in sorted(ctx.source.prices.items()):
        if (store, key) in tgt and tgt[(store, key)] != price:
            exc.append({"key": key, "store": store, "detail": f"source {price} vs target {tgt[(store, key)]:.2f}",
                        "source": str(price), "target": f"{tgt[(store, key)]:.2f}"})
    compared = sum(1 for k in ctx.source.prices if k in tgt)
    return CheckResult("price_match", CHECKS["price_match"][0], FAIL if exc else PASS, len(ctx.source.prices), compared,
                       f"{compared - len(exc)} of {compared} store prices match", exc)


@check("missing_prices", "Every in-scope item has a price in every store")
def missing_prices(ctx):
    tgt = _target_prices(ctx.conn)
    loaded_items = {r[0] for r in ctx.conn.execute("SELECT item_id FROM item")}
    exc = []
    for key in sorted(loaded_items & set(ctx.source.items)):
        for store in ctx.rollout.stores:
            if (store, key) not in tgt:
                where = "no valid price in source export" if (store, key) not in ctx.source.prices else "price dropped before target"
                exc.append({"key": key, "store": store, "detail": where, "source": ctx.source.items[key]["description"]})
    return CheckResult("missing_prices", CHECKS["missing_prices"][0], FAIL if exc else PASS,
                       len(loaded_items) * len(ctx.rollout.stores), len(tgt), f"{len(exc)} item/store prices missing", exc)


@check("invalid_prices", "No zero or negative prices")
def invalid_prices(ctx):
    rows = ctx.conn.execute("SELECT store_id, item_id, price_minor FROM item_price WHERE price_minor <= 0 ORDER BY 2, 1").fetchall()
    exc = [{"key": i, "store": s, "detail": f"price {p / 100:.2f}", "target": f"{p / 100:.2f}"} for s, i, p in rows]
    return CheckResult("invalid_prices", CHECKS["invalid_prices"][0], FAIL if exc else PASS, 0, len(rows),
                       f"{len(rows)} zero/negative prices", exc)


@check("duplicate_barcodes", "Barcodes are unique and all loaded")
def duplicate_barcodes(ctx):
    owners = defaultdict(set)
    for barcode, key in ctx.source.barcodes:
        owners[re.sub(r"\D", "", barcode)].add(key)
    target = set(ctx.conn.execute("SELECT barcode, item_id FROM item_barcode"))
    loaded_items = {r[0] for r in ctx.conn.execute("SELECT item_id FROM item")}
    shared = [{"key": ", ".join(sorted(keys)), "detail": f"barcode {bc} on {len(keys)} items"}
              for bc, keys in sorted(owners.items()) if len(keys) > 1]
    lost = [{"key": key, "detail": f"barcode {bc} not loaded on this item"} for bc, (key,) in
            ((bc, tuple(keys)) for bc, keys in sorted(owners.items()) if len(keys) == 1)
            if (bc, key) not in target and key in loaded_items]
    summary = f"{len(shared)} barcodes shared by more than one item" + (f", {len(lost)} missing or on another item in target" if lost else "")
    return CheckResult("duplicate_barcodes", CHECKS["duplicate_barcodes"][0], FAIL if shared or lost else PASS,
                       len(ctx.source.barcodes), len(target), summary, shared + lost)


@check("duplicate_source_keys", "No item code appears twice in the source")
def duplicate_source_keys(ctx):
    exc = [{"key": k, "detail": f"{n} rows in source item master"} for k, n in sorted(ctx.source.item_key_rows.items()) if n > 1]
    return CheckResult("duplicate_source_keys", CHECKS["duplicate_source_keys"][0], FAIL if exc else PASS,
                       sum(ctx.source.item_key_rows.values()), len(ctx.source.items), f"{len(exc)} duplicated item codes", exc)


@check("description_truncation", "Descriptions fit the target POS (40 chars)")
def description_truncation(ctx):
    tgt = dict(ctx.conn.execute("SELECT item_id, description FROM item"))
    exc = [{"key": k, "detail": "shortened for receipt/shelf label", "source": v["description"], "target": tgt[k]}
           for k, v in sorted(ctx.source.items.items()) if k in tgt and tgt[k] != v["description"]
           and len(v["description"]) > len(tgt[k])]
    return CheckResult("description_truncation", CHECKS["description_truncation"][0], WARN if exc else PASS,
                       len(ctx.source.items), len(tgt), f"{len(exc)} descriptions truncated", exc)


def run_checks(ctx, selected="all"):
    names = list(CHECKS) if selected == "all" else list(selected)
    if not names:
        raise ValueError("rollout selects no reconciliation checks")
    return [CHECKS[n][1](ctx) for n in names]
