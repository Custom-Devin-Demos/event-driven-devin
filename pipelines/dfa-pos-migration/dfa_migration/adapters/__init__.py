"""Source adapters read a store-group export into a SourceExtract, independently of the
field map, so reconciliation compares the target against the source and not against
the converter's own output. Add one adapter per source system."""
from dataclasses import dataclass, field
from decimal import Decimal


@dataclass
class SourceExtract:
    stores: list = field(default_factory=list)          # store codes present in the export
    items: dict = field(default_factory=dict)            # item key -> {"description": str}
    item_key_rows: dict = field(default_factory=dict)    # item key -> number of in-scope rows
    barcodes: list = field(default_factory=list)         # (barcode, item key)
    prices: dict = field(default_factory=dict)           # (store, item key) -> Decimal


def get_adapter(name):
    from . import diebold_nixdorf, icg

    adapters = {"icg": icg.extract, "diebold_nixdorf": diebold_nixdorf.extract}
    if name not in adapters:
        raise KeyError(f"unknown source adapter {name!r}; known: {sorted(adapters)}")
    return adapters[name]


__all__ = ["SourceExtract", "Decimal", "get_adapter"]
