"""Diebold Nixdorf item/price export: one pipe-delimited ITEMPRICE.DAT row per store x item."""
import csv
from decimal import Decimal, InvalidOperation

from . import SourceExtract


def extract(rollout) -> SourceExtract:
    ex = SourceExtract()
    with (rollout.source_dir / "ITEMPRICE.DAT").open(encoding=rollout.encoding, newline="") as fh:
        rows = [r for r in csv.DictReader(fh, delimiter="|") if r["STORE_NO"].strip() in rollout.stores]
    ex.stores = sorted({r["STORE_NO"].strip() for r in rows})
    seen_barcodes = set()
    for r in rows:
        if r["STATUS"].strip() != "A":
            continue
        key, store = r["ITEM_NO"].strip(), r["STORE_NO"].strip()
        if key not in ex.items:
            ex.items[key] = {"description": r["SHORT_DESC"].strip()}
            ex.item_key_rows[key] = 1
        if (r["EAN"].strip(), key) not in seen_barcodes:
            seen_barcodes.add((r["EAN"].strip(), key))
            ex.barcodes.append((r["EAN"].strip(), key))
        try:
            ex.prices[(store, key)] = Decimal((r["PRICE"] or "").strip())
        except InvalidOperation:
            continue
    return ex
