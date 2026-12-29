CREATE TABLE roles (
    code text PRIMARY KEY CHECK (code IN ('staff', 'cashier', 'manager', 'owner'))
);
INSERT INTO roles VALUES ('staff'), ('cashier'), ('manager'), ('owner');

CREATE TABLE branches (
    id uuid PRIMARY KEY,
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    active boolean NOT NULL DEFAULT true
);

CREATE TABLE users (
    id uuid PRIMARY KEY,
    login_name text NOT NULL UNIQUE CHECK (login_name ~ '^[a-z0-9][a-z0-9._-]{0,127}$'),
    display_name text NOT NULL,
    password_hash text NOT NULL,
    role_code text NOT NULL REFERENCES roles(code),
    active boolean NOT NULL DEFAULT true,
    must_change_password boolean NOT NULL DEFAULT true
);

CREATE TABLE user_branch_access (
    user_id uuid NOT NULL REFERENCES users(id),
    branch_id uuid NOT NULL REFERENCES branches(id),
    PRIMARY KEY (user_id, branch_id)
);

CREATE TABLE shifts (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL REFERENCES branches(id),
    business_date date NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
    UNIQUE (branch_id, id)
);

CREATE TABLE shift_assignments (
    branch_id uuid NOT NULL,
    shift_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id),
    PRIMARY KEY (shift_id, user_id),
    FOREIGN KEY (branch_id, shift_id) REFERENCES shifts(branch_id, id)
);
CREATE INDEX shift_assignments_user ON shift_assignments(user_id, shift_id);

CREATE TABLE sessions (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id),
    token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
    csrf_token text NOT NULL,
    created_at timestamptz NOT NULL,
    last_activity_at timestamptz NOT NULL CHECK (last_activity_at >= created_at),
    revoked_at timestamptz
);
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE login_attempts (
    login_name text PRIMARY KEY,
    window_started_at timestamptz NOT NULL,
    attempts integer NOT NULL CHECK (attempts > 0)
);

CREATE TABLE dining_tables (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL REFERENCES branches(id),
    code text NOT NULL,
    display_name text NOT NULL,
    active boolean NOT NULL DEFAULT true,
    UNIQUE (branch_id, code),
    UNIQUE (branch_id, id)
);

CREATE TABLE menu_items (
    id uuid PRIMARY KEY,
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    active boolean NOT NULL DEFAULT true
);

CREATE TABLE branch_menu_items (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL REFERENCES branches(id),
    menu_item_id uuid NOT NULL REFERENCES menu_items(id),
    price_vnd bigint NOT NULL CHECK (price_vnd >= 0),
    active boolean NOT NULL DEFAULT true,
    UNIQUE (branch_id, menu_item_id),
    UNIQUE (branch_id, id)
);

CREATE TABLE inventory_items (
    id uuid PRIMARY KEY,
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    unit text NOT NULL,
    allows_fraction boolean NOT NULL DEFAULT false,
    active boolean NOT NULL DEFAULT true
);

CREATE TABLE stock_balances (
    branch_id uuid NOT NULL REFERENCES branches(id),
    inventory_item_id uuid NOT NULL REFERENCES inventory_items(id),
    on_hand numeric(18,3) NOT NULL CHECK (on_hand >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (branch_id, inventory_item_id)
);

CREATE TABLE inventory_transactions (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    inventory_item_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('opening', 'in', 'out', 'adjustment')),
    delta numeric(18,3) NOT NULL CHECK (delta <> 0),
    recorded_at timestamptz NOT NULL DEFAULT now(),
    recorded_by uuid NOT NULL REFERENCES users(id),
    reason text,
    FOREIGN KEY (branch_id, inventory_item_id) REFERENCES stock_balances(branch_id, inventory_item_id),
    CHECK ((kind IN ('opening', 'in') AND delta > 0) OR (kind = 'out' AND delta < 0) OR kind = 'adjustment')
);
CREATE UNIQUE INDEX inventory_one_opening ON inventory_transactions(branch_id, inventory_item_id) WHERE kind = 'opening';

CREATE TABLE audit_logs (
    id uuid PRIMARY KEY,
    branch_id uuid REFERENCES branches(id),
    actor_id uuid REFERENCES users(id),
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid,
    request_id text,
    recorded_at timestamptz NOT NULL,
    details jsonb NOT NULL DEFAULT '{}'::jsonb
);
