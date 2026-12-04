"""Apply a YAML field map to a store-group export and produce target POS rows."""
import csv
from dataclasses import dataclass, field

from .transforms import TransformError, apply_transforms

ENTITY_ORDER = ["store", "item", "item_barcode", "item_price"]


@dataclass
class ConversionResult:
    rows: dict = field(default_factory=dict)        # entity -> list[dict]
    log: list = field(default_factory=list)         # dicts: entity, source_key, severity, reason
    source_counts: dict = field(default_factory=dict)


def read_source(rollout, source_name):
    spec = rollout.field_map["sources"][source_name]
    path = rollout.source_dir / spec["file"]
    with path.open(encoding=rollout.encoding, newline="") as fh:
        return list(csv.DictReader(fh, delimiter=spec.get("delimiter", ",")))


def _source_rows(rollout, entity, cache):
    def get(name):
        if name not in cache:
            cache[name] = read_source(rollout, name)
        return cache[name]

    rows = get(entity["source"])
    join = entity.get("join")
    if not join:
        return rows
    by_key = {}
    for r in get(join["source"]):
        by_key.setdefault((r[join["by"]] or "").strip(), []).append(r)
    joined = []
    for r in rows:
        for other in by_key.get((r[join["by"]] or "").strip(), []):
            merged = dict(r)
            merged.update({f"{join['source']}.{k}": v for k, v in other.items()})
            joined.append(merged)
    return joined


def convert(rollout) -> ConversionResult:
    fmap = rollout.field_map
    lookups = fmap.get("lookups", {})
    result = ConversionResult()
    cache = {}
    excluded = {}

    for name in ENTITY_ORDER:
        entity = fmap["entities"].get(name)
        if entity is None:
            continue
        out, seen = [], set()
        src_rows = _source_rows(rollout, entity, cache)
        result.source_counts[name] = len(src_rows)
        parent = entity.get("parent")
        parent_keys = {r[parent["field"]] for r in result.rows.get(parent["entity"], [])} if parent else None

        for src in src_rows:
            source_key = "/".join((src.get(entity["fields"][k]["from"]) or "").strip() for k in entity["key"])
            if any(src.get(col, "").strip() in vals for col, vals in entity.get("exclude_when", {}).items()):
                excluded.setdefault(name, set()).add(source_key)
                continue
            row, warnings, error = {}, [], None
            for target_field, spec in entity["fields"].items():
                raw = src.get(spec["from"])
                try:
                    value = apply_transforms(raw, spec.get("transform", []), lookups, warnings)
                except TransformError as exc:
                    error = f"{target_field}: {exc}"
                    break
                if value is None and spec.get("required"):
                    error = f"{target_field}: required value missing"
                    break
                row[target_field] = value
            if error:
                result.log.append({"entity": name, "source_key": source_key, "severity": "error", "reason": error})
                continue
            if parent_keys is not None and row[parent["field"]] not in parent_keys:
                if row[parent["field"]] not in excluded.get(parent["entity"], set()):
                    result.log.append({"entity": name, "source_key": source_key, "severity": "error",
                                       "reason": f"parent {parent['entity']} {row[parent['field']]} was not converted"})
                continue
            if name == "item_price" and row["store_id"] not in rollout.stores:
                continue
            key = tuple(row[k] for k in entity["key"])
            if entity.get("dedupe_on_key") and key in seen:
                continue
            seen.add(key)
            for w in warnings:
                result.log.append({"entity": name, "source_key": source_key, "severity": "warning", "reason": w})
            out.append(row)
        if name == "store":
            out = [r for r in out if r["store_id"] in rollout.stores]
        result.rows[name] = out
    return result
