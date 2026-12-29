CREATE TABLE menu_item_versions (
    menu_item_id uuid NOT NULL REFERENCES menu_items(id),
    effective_at timestamptz NOT NULL,
    name text NOT NULL,
    active boolean NOT NULL,
    PRIMARY KEY (menu_item_id, effective_at)
);

CREATE TABLE branch_menu_versions (
    branch_id uuid NOT NULL,
    branch_menu_item_id uuid NOT NULL,
    effective_at timestamptz NOT NULL,
    price_vnd bigint NOT NULL CHECK (price_vnd >= 0),
    active boolean NOT NULL,
    PRIMARY KEY (branch_id, branch_menu_item_id, effective_at),
    FOREIGN KEY (branch_id, branch_menu_item_id) REFERENCES branch_menu_items(branch_id, id)
);

-- The old catalog exposes only current values, so earlier prices are unknown.
INSERT INTO menu_item_versions (menu_item_id,effective_at,name,active)
SELECT id,transaction_timestamp(),name,active FROM menu_items;
INSERT INTO branch_menu_versions (branch_id,branch_menu_item_id,effective_at,price_vnd,active)
SELECT branch_id,id,transaction_timestamp(),price_vnd,active FROM branch_menu_items;
