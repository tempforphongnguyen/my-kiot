CREATE TABLE stock_counts (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL REFERENCES branches(id),
    counted_at timestamptz NOT NULL,
    business_date date NOT NULL,
    counted_by uuid NOT NULL REFERENCES users(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (branch_id, id)
);
CREATE INDEX stock_counts_branch_date ON stock_counts(branch_id, business_date);

CREATE TABLE stock_count_lines (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    stock_count_id uuid NOT NULL,
    inventory_item_id uuid NOT NULL,
    book_qty numeric(18,3) NOT NULL CHECK (book_qty >= 0),
    counted_qty numeric(18,3) NOT NULL CHECK (counted_qty >= 0),
    variance numeric(18,3) GENERATED ALWAYS AS (counted_qty - book_qty) STORED,
    reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    FOREIGN KEY (branch_id, stock_count_id) REFERENCES stock_counts(branch_id, id),
    FOREIGN KEY (branch_id, inventory_item_id) REFERENCES stock_balances(branch_id, inventory_item_id),
    UNIQUE (stock_count_id, inventory_item_id),
    UNIQUE (branch_id, id),
    UNIQUE (branch_id, id, inventory_item_id),
    CHECK (variance = 0 OR reason IS NOT NULL)
);
CREATE INDEX stock_count_lines_branch ON stock_count_lines(branch_id, id);

CREATE TABLE stock_adjustment_decisions (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    line_id uuid NOT NULL UNIQUE,
    inventory_item_id uuid NOT NULL,
    decision text NOT NULL CHECK (decision IN ('approve','reject')),
    reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
    decided_by uuid NOT NULL REFERENCES users(id),
    decided_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (branch_id, line_id, inventory_item_id) REFERENCES stock_count_lines(branch_id, id, inventory_item_id),
    UNIQUE (branch_id, id, inventory_item_id),
    CHECK (decision <> 'reject' OR reason IS NOT NULL)
);

ALTER TABLE inventory_transactions ADD COLUMN adjustment_decision_id uuid UNIQUE;
ALTER TABLE inventory_transactions ADD FOREIGN KEY (branch_id, adjustment_decision_id, inventory_item_id)
    REFERENCES stock_adjustment_decisions(branch_id, id, inventory_item_id);
ALTER TABLE inventory_transactions ADD CHECK ((kind = 'adjustment') = (adjustment_decision_id IS NOT NULL));
CREATE INDEX inventory_transactions_branch_time ON inventory_transactions(branch_id, inventory_item_id, recorded_at);
