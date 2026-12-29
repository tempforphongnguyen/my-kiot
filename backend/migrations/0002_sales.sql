CREATE TABLE bills (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL REFERENCES branches(id),
    table_id uuid,
    parent_bill_id uuid,
    bill_no bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
    version bigint NOT NULL DEFAULT 1 CHECK (version BETWEEN 1 AND 9007199254740991),
    guest_arrived_at timestamptz,
    opened_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz,
    business_date date,
    effective_total_vnd bigint NOT NULL DEFAULT 0 CHECK (effective_total_vnd >= 0),
    created_by uuid NOT NULL REFERENCES users(id),
    UNIQUE (branch_id, id),
    UNIQUE (branch_id, id, table_id),
    FOREIGN KEY (branch_id, table_id) REFERENCES dining_tables(branch_id, id),
    FOREIGN KEY (branch_id, parent_bill_id, table_id) REFERENCES bills(branch_id, id, table_id),
    CHECK (parent_bill_id IS NULL OR (parent_bill_id <> id AND table_id IS NOT NULL)),
    CHECK ((closed_at IS NULL) = (business_date IS NULL)),
    CHECK (status <> 'paid' OR closed_at IS NOT NULL),
    CHECK (status <> 'open' OR closed_at IS NULL)
);
CREATE INDEX bills_open_table ON bills(branch_id, table_id) WHERE status='open';
CREATE INDEX bills_branch_day ON bills(branch_id, business_date, closed_at) WHERE business_date IS NOT NULL;

CREATE TABLE bill_items (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    bill_id uuid NOT NULL,
    branch_menu_item_id uuid NOT NULL,
    source_bill_item_id uuid,
    item_name_snapshot text NOT NULL,
    unit_price_vnd bigint NOT NULL CHECK (unit_price_vnd >= 0),
    quantity integer NOT NULL CHECK (quantity > 0),
    is_gift boolean NOT NULL DEFAULT false,
    line_total_vnd bigint NOT NULL CHECK (line_total_vnd >= 0),
    removed_at timestamptz,
    UNIQUE (branch_id, id),
    FOREIGN KEY (branch_id, bill_id) REFERENCES bills(branch_id, id),
    FOREIGN KEY (branch_id, branch_menu_item_id) REFERENCES branch_menu_items(branch_id, id),
    FOREIGN KEY (branch_id, source_bill_item_id) REFERENCES bill_items(branch_id, id),
    CHECK (line_total_vnd = CASE WHEN is_gift THEN 0 ELSE unit_price_vnd::numeric * quantity END)
);
CREATE INDEX bill_items_bill ON bill_items(branch_id, bill_id, id) WHERE removed_at IS NULL;

CREATE TABLE payments (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    bill_id uuid NOT NULL UNIQUE,
    amount_vnd bigint NOT NULL CHECK (amount_vnd >= 0),
    collection_mode text NOT NULL CHECK (collection_mode IN ('direct', 'manual_backfill')),
    received_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL,
    recorded_by uuid NOT NULL REFERENCES users(id),
    FOREIGN KEY (branch_id, bill_id) REFERENCES bills(branch_id, id),
    CHECK (received_at <= recorded_at)
);

CREATE TABLE bill_history (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    bill_id uuid NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    action text NOT NULL CHECK (action IN ('close', 'cancel_empty', 'modify', 'cancel')),
    before_snapshot jsonb,
    after_snapshot jsonb NOT NULL,
    difference_vnd bigint NOT NULL,
    reason text,
    acted_by uuid NOT NULL REFERENCES users(id),
    acted_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (branch_id, bill_id) REFERENCES bills(branch_id, id),
    UNIQUE (bill_id, version),
    CHECK (action NOT IN ('modify', 'cancel') OR reason IS NOT NULL)
);

CREATE TABLE idempotency_records (
    branch_id uuid NOT NULL REFERENCES branches(id),
    actor_id uuid NOT NULL REFERENCES users(id),
    operation text NOT NULL,
    request_key text NOT NULL CHECK (length(request_key) BETWEEN 16 AND 128),
    request_fingerprint text NOT NULL,
    response_summary jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, actor_id, operation, request_key)
);
