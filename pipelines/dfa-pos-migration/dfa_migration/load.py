"""Test load: insert converted rows into a SQLite copy of the target POS schema."""
import sqlite3
from pathlib import Path

from .config import REPO_ROOT
from .convert import ENTITY_ORDER

SCHEMA = REPO_ROOT / "target" / "schema.sql"


def test_load(conversion, db_path: Path):
    if db_path.exists():
        db_path.unlink()
    conn = sqlite3.connect(db_path)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA.read_text())
    loaded, rejects = {}, []
    for entity in ENTITY_ORDER:
        rows = conversion.rows.get(entity, [])
        loaded[entity] = 0
        for row in rows:
            cols = ", ".join(row)
            marks = ", ".join("?" for _ in row)
            try:
                conn.execute(f"INSERT INTO {entity} ({cols}) VALUES ({marks})", list(row.values()))
                loaded[entity] += 1
            except sqlite3.IntegrityError as exc:
                key = row.get("item_id") or row.get("store_id") or row.get("barcode")
                rejects.append({"entity": entity, "key": key, "reason": str(exc), "row": row})
    conn.commit()
    return conn, loaded, rejects
