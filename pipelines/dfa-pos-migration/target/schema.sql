-- Target POS staging schema used for the test load.
CREATE TABLE store (
    store_id   TEXT PRIMARY KEY,
    store_name TEXT,
    currency   TEXT NOT NULL CHECK (length(currency) = 3)
);

CREATE TABLE item (
    item_id         TEXT PRIMARY KEY,
    sku             TEXT NOT NULL,
    description     TEXT NOT NULL CHECK (length(description) <= 40),
    department_code TEXT NOT NULL,
    brand           TEXT,
    tax_group       TEXT NOT NULL,
    uom             TEXT NOT NULL,
    created_date    TEXT
);

CREATE TABLE item_barcode (
    barcode TEXT PRIMARY KEY CHECK (length(barcode) IN (8, 12, 13, 14)),
    item_id TEXT NOT NULL REFERENCES item (item_id)
);

CREATE TABLE item_price (
    store_id       TEXT NOT NULL REFERENCES store (store_id),
    item_id        TEXT NOT NULL REFERENCES item (item_id),
    price_minor    INTEGER NOT NULL,
    currency       TEXT NOT NULL,
    effective_from TEXT NOT NULL,
    effective_to   TEXT,
    PRIMARY KEY (store_id, item_id)
);
