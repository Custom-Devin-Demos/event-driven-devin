"""Field transforms referenced by name from the YAML field maps."""
import re
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation


class TransformError(ValueError):
    pass


class Truncated(Exception):
    """Raised alongside a value when truncate shortened it (a warning, not an error)."""


def parse_decimal_comma(value: str) -> Decimal:
    """'1.299,50' -> Decimal('1299.50') (ICG / Spanish locale)."""
    try:
        return Decimal(value.replace(".", "").replace(",", "."))
    except InvalidOperation as exc:
        raise TransformError(f"not a decimal: {value!r}") from exc


def apply_transforms(value, steps, lookups, warnings):
    for step in steps:
        name, _, arg = step.partition(":")
        if value is None:
            return None
        if name == "strip":
            value = value.strip()
        elif name == "upper":
            value = value.upper()
        elif name == "title":
            value = value.title()
        elif name == "collapse_spaces":
            value = re.sub(r"\s+", " ", value)
        elif name == "digits_only":
            value = re.sub(r"\D", "", value)
        elif name == "truncate":
            limit = int(arg)
            if len(value) > limit:
                warnings.append(f"truncated to {limit} chars: {value!r}")
                value = value[:limit].rstrip()
        elif name == "lookup":
            table = lookups[arg]
            if value not in table:
                raise TransformError(f"no {arg} mapping for {value!r}")
            value = table[value]
        elif name == "decimal_comma":
            value = parse_decimal_comma(value)
        elif name == "decimal":
            try:
                value = Decimal(value)
            except InvalidOperation as exc:
                raise TransformError(f"not a decimal: {value!r}") from exc
        elif name == "minor_units":
            if not Decimal(value).is_finite():
                raise TransformError(f"not a finite price: {value!r}")
            value = int((Decimal(value) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        elif name == "date":
            try:
                value = datetime.strptime(value, arg).date().isoformat()
            except ValueError as exc:
                raise TransformError(f"bad date {value!r} for format {arg}") from exc
        else:
            raise TransformError(f"unknown transform {name!r}")
        if value == "":
            value = None
    return value
