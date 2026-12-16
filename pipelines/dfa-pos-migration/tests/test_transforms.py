from decimal import Decimal

import pytest

from dfa_migration.transforms import TransformError, apply_transforms, parse_decimal_comma


def test_decimal_comma_handles_thousands_separator():
    assert parse_decimal_comma("1.299,00") == Decimal("1299.00")
    assert parse_decimal_comma("24,995") == Decimal("24.995")


def test_minor_units_rounds_half_up():
    assert apply_transforms("187,995", ["decimal_comma", "minor_units"], {}, []) == 18800


def test_truncate_records_a_warning():
    warnings = []
    assert apply_transforms("x" * 45, ["truncate:40"], {}, warnings) == "x" * 40
    assert warnings


def test_unmapped_lookup_is_an_error():
    with pytest.raises(TransformError):
        apply_transforms("99", ["lookup:department"], {"department": {"1": "FRAG"}}, [])


def test_date_reformat():
    assert apply_transforms("01/11/2026", ["date:%d/%m/%Y"], {}, []) == "2026-11-01"
