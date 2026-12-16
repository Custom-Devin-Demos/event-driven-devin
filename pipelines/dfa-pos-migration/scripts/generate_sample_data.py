"""Generate the fictional DFA store-group exports used by the demo.

Deterministic (fixed seed) so the demo numbers never change between runs.
All products, prices and codes are invented sample data.
"""
import csv
import random
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "data" / "source"

DEPARTMENTS = {
    "1": ("Fragrance", ["Eau de Parfum 100ml", "Eau de Toilette 50ml", "Parfum 30ml", "Coffret Découverte", "Body Mist 200ml"],
          ["Maison Lumière", "Atelier Solé", "Rivage", "Noir Cédre", "Bellamar"], (48, 210)),
    "2": ("Cosmetics", ["Sérum Réparateur 30ml", "Crème Hydratante 50ml", "Lip Palette", "Mascara Volume", "Eye Contour Gel"],
          ["Lumi Skin", "Atelier Solé", "Perla Beauty", "Kora"], (18, 140)),
    "3": ("Liquor", ["Single Malt 12 Años 1L", "Reserva Rum 1L", "Añejo Tequila 750ml", "London Dry Gin 1L", "Cognac VSOP 1L", "Edición Limitada Whisky 700ml"],
          ["Highland Reserve", "Casa Caribe", "Agave Real", "Thames & Co", "Château Brume"], (28, 320)),
    "4": ("Tobacco", ["Cigarettes Carton 200", "Cigarillos 10pk", "Hand Rolled Cigar Box 25"],
          ["Coronado", "Royal Leaf", "Habana Sol"], (36, 260)),
    "5": ("Confectionery", ["Chocolate Truffles 250g", "Dulce de Leche Bites 300g", "Mint Tin Assortment", "Turrón Selection 200g"],
          ["Choco Andes", "Dulcería Miami", "Alpine Gold"], (6, 38)),
    "6": ("Watches", ["Automatic Chronograph 42mm", "Dress Watch Leather", "Dive Watch 300m"],
          ["Vantage Horlogerie", "Meridian", "Orbis"], (450, 3400)),
    "7": ("Accessories", ["Silk Scarf", "Leather Card Holder", "Polarized Sunglasses", "Travel Pillow"],
          ["Bellamar", "Rivage", "Andes Leather"], (22, 260)),
}
TAX = {"1": "0", "2": "0", "3": "0", "4": "2", "5": "1", "6": "0", "7": "1"}
UOM = {"3": "BOT", "4": "PAQ"}


def es_money(value: Decimal, places: int = 2) -> str:
    q = f"{value:,.{places}f}"
    return q.replace(",", "_").replace(".", ",").replace("_", ".")


def make_items(rng, prefix, count, start):
    items = []
    for i in range(count):
        dept = rng.choice(list(DEPARTMENTS))
        _, names, brands, (lo, hi) = DEPARTMENTS[dept]
        brand = rng.choice(brands)
        name = rng.choice(names)
        code = f"{start + i:06d}"
        price = Decimal(rng.randint(lo * 100, hi * 100)) / 100
        price = price.quantize(Decimal("1")) - Decimal("0.01") if price > 100 else price
        items.append({
            "CODARTICULO": code,
            "REFERENCIA": f"{prefix}{rng.randint(10000, 99999)}",
            "DESCRIPCION": f"{brand} {name}",
            "DEPARTAMENTO": dept,
            "MARCA": brand.upper(),
            "IVA": TAX[dept],
            "UNIDADMEDIDA": UOM.get(dept, "UD"),
            "DESCATALOGADO": "F",
            "FECHAALTA": f"{rng.randint(1, 28):02d}/{rng.randint(1, 12):02d}/{rng.choice([2019, 2020, 2021, 2022, 2023, 2024])}",
            "_price": price,
            "_ean": f"{rng.choice(['84', '30', '50', '76', '00'])}{rng.randint(10**10, 10**11 - 1)}",
        })
    return items


def write(path: Path, header, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="cp1252") as fh:
        w = csv.writer(fh, delimiter=";", lineterminator="\r\n")
        w.writerow(header)
        w.writerows(rows)


def icg_group(name, prefix, stores, tariffs, count, start, seed, issues):
    rng = random.Random(seed)
    items = make_items(rng, prefix, count, start)
    for it in rng.sample(items, issues.get("discontinued", 0)):
        it["DESCATALOGADO"] = "T"
    active = [it for it in items if it["DESCATALOGADO"] == "F"]
    picked = rng.sample(active, 40)
    pool = iter(picked)

    for _ in range(issues.get("unmapped_department", 0)):
        next(pool)["DEPARTAMENTO"] = "99"
    for _ in range(issues.get("long_description", 0)):
        it = next(pool)
        it["DESCRIPCION"] = f"{it['DESCRIPCION']} Edición Exclusiva Travel Retail"
    dup_barcodes = []
    for _ in range(issues.get("duplicate_barcode", 0)):
        a, b = next(pool), next(pool)
        b["_ean"] = a["_ean"]
        dup_barcodes.append((a["CODARTICULO"], b["CODARTICULO"]))
    missing_price = [next(pool) for _ in range(issues.get("missing_price", 0))]
    half_cent = [next(pool) for _ in range(issues.get("half_cent_price", 0))]
    zero_price = [next(pool) for _ in range(issues.get("zero_price", 0))]
    dup_keys = [next(pool) for _ in range(issues.get("duplicate_key", 0))]

    art_header = ["CODARTICULO", "REFERENCIA", "DESCRIPCION", "DEPARTAMENTO", "MARCA", "IVA", "UNIDADMEDIDA", "DESCATALOGADO", "FECHAALTA"]
    art_rows = [[it[h] for h in art_header] for it in items]
    for it in dup_keys:
        row = [it[h] for h in art_header]
        row[2] = row[2].upper()
        row[1] = f"{prefix}{rng.randint(10000, 99999)}"
        art_rows.append(row)
    rng.shuffle(art_rows)
    write(ROOT / name / "articulos.csv", art_header, art_rows)

    write(ROOT / name / "codigos_barras.csv", ["CODARTICULO", "CODBARRAS"],
          [[it["CODARTICULO"], it["_ean"]] for it in items])

    write(ROOT / name / "tiendas.csv", ["CODTIENDA", "NOMBRE", "IDTARIFA", "MONEDA"],
          [[code, label, tariff, "USD"] for code, label, tariff in stores])

    tar_rows = []
    for tariff, uplift in tariffs:
        for it in items:
            if tariff == tariffs[-1][0] and it in missing_price:
                continue
            price = (it["_price"] * uplift).quantize(Decimal("0.01"))
            places = 2
            if it in half_cent and tariff == tariffs[0][0]:
                price = price + Decimal("0.005")
                places = 3
            if it in zero_price:
                price = Decimal("0")
            tar_rows.append([tariff, it["CODARTICULO"], es_money(price, places), "USD", "01/11/2026", "31/12/2099"])
    write(ROOT / name / "tarifas.csv", ["IDTARIFA", "CODARTICULO", "PRECIO", "MONEDA", "FECHAINI", "FECHAFIN"], tar_rows)


def dn_group(name, stores, count, start, seed):
    rng = random.Random(seed)
    items = make_items(rng, "DN", count, start)
    header = ["STORE_NO", "ITEM_NO", "EAN", "SHORT_DESC", "MERCH_GRP", "VAT_CODE", "UNIT", "PRICE", "CURRENCY", "VALID_FROM", "STATUS"]
    groups = {"1": "110", "2": "120", "3": "210", "4": "220", "5": "310", "6": "410", "7": "420"}
    rows = []
    for store, uplift in stores:
        for it in items:
            rows.append([store, f"DN{it['CODARTICULO']}", it["_ean"], it["DESCRIPCION"][:30], groups[it["DEPARTAMENTO"]],
                         {"0": "Z", "1": "S", "2": "X"}[TAX[it["DEPARTAMENTO"]]], "EA" if it["UNIDADMEDIDA"] != "PAQ" else "PK",
                         f"{(it['_price'] * uplift).quantize(Decimal('0.01'))}", "USD", "20261101", "A"])
    path = ROOT / name / "ITEMPRICE.DAT"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh, delimiter="|", lineterminator="\n")
        w.writerow(header)
        w.writerows(rows)


if __name__ == "__main__":
    icg_group(
        "mia-airport", "MIA",
        stores=[("MIA-D12", "MIA Concourse D Gate 12", "T01"), ("MIA-D30", "MIA Concourse D Gate 30", "T01"),
                ("MIA-E05", "MIA Concourse E Gate 5", "T02"), ("MIA-J03", "MIA Concourse J Gate 3", "T02")],
        tariffs=[("T01", Decimal("1.00")), ("T02", Decimal("1.04"))],
        count=520, start=100001, seed=2026,
        issues={"discontinued": 38, "unmapped_department": 5, "long_description": 9, "duplicate_barcode": 3,
                "missing_price": 6, "half_cent_price": 3, "zero_price": 1, "duplicate_key": 2},
    )
    icg_group(
        "texas-border", "TXB",
        stores=[("LRD-01", "Laredo Bridge Store", "T10"), ("HID-01", "Hidalgo Bridge Store", "T10"),
                ("BRO-01", "Brownsville Bridge Store", "T11")],
        tariffs=[("T10", Decimal("1.00")), ("T11", Decimal("0.98"))],
        count=310, start=300001, seed=77,
        issues={"discontinued": 21, "long_description": 4},
    )
    dn_group("california-dn", stores=[("4101", Decimal("1.00")), ("4102", Decimal("1.00")), ("4203", Decimal("1.03"))],
             count=260, start=500001, seed=811)
    print("sample data written to", ROOT)
