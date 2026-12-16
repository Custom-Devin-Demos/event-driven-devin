"""ICG FrontRetail export: articulos / codigos_barras / tarifas / tiendas (; delimited, decimal comma)."""
import csv
from decimal import Decimal, InvalidOperation

from . import SourceExtract


def _read(rollout, name):
    with (rollout.source_dir / name).open(encoding=rollout.encoding, newline="") as fh:
        return list(csv.DictReader(fh, delimiter=";"))


def extract(rollout) -> SourceExtract:
    ex = SourceExtract()
    tiendas = [t for t in _read(rollout, "tiendas.csv") if t["CODTIENDA"].strip() in rollout.stores]
    ex.stores = [t["CODTIENDA"].strip() for t in tiendas]

    for a in _read(rollout, "articulos.csv"):
        if a["DESCATALOGADO"].strip() == "T":
            continue
        key = a["CODARTICULO"].strip()
        ex.item_key_rows[key] = ex.item_key_rows.get(key, 0) + 1
        ex.items.setdefault(key, {"description": a["DESCRIPCION"].strip()})

    ex.barcodes = [(b["CODBARRAS"].strip(), b["CODARTICULO"].strip())
                   for b in _read(rollout, "codigos_barras.csv") if b["CODARTICULO"].strip() in ex.items]

    stores_by_tariff = {}
    for t in tiendas:
        stores_by_tariff.setdefault(t["IDTARIFA"].strip(), []).append(t["CODTIENDA"].strip())
    for p in _read(rollout, "tarifas.csv"):
        key = p["CODARTICULO"].strip()
        if key not in ex.items:
            continue
        try:
            price = Decimal((p["PRECIO"] or "").strip().replace(".", "").replace(",", "."))
        except InvalidOperation:
            continue
        for store in stores_by_tariff.get(p["IDTARIFA"].strip(), []):
            ex.prices[(store, key)] = price
    return ex
