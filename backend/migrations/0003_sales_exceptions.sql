CREATE TABLE item_events (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    bill_item_id uuid NOT NULL,
    type text NOT NULL CHECK (type IN ('gift','defect')),
    reason_code text NOT NULL CHECK (length(trim(reason_code)) BETWEEN 1 AND 128),
    note text CHECK (length(note) <= 1000),
    resolution text CHECK (resolution IN ('remake','replace','other')),
    affected_quantity integer NOT NULL CHECK (affected_quantity > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    created_by uuid NOT NULL REFERENCES users(id),
    UNIQUE (branch_id,id),
    FOREIGN KEY (branch_id,bill_item_id) REFERENCES bill_items(branch_id,id),
    CHECK (type <> 'gift' OR resolution IS NULL)
);
CREATE INDEX item_events_item ON item_events(branch_id,bill_item_id,created_at);

CREATE TABLE gift_decisions (
    id uuid PRIMARY KEY,
    branch_id uuid NOT NULL,
    item_event_id uuid NOT NULL UNIQUE,
    decision text NOT NULL CHECK (decision IN ('approve','reject')),
    reason text CHECK (length(reason) <= 1000),
    decided_by uuid NOT NULL REFERENCES users(id),
    decided_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (branch_id,item_event_id) REFERENCES item_events(branch_id,id),
    CHECK (decision <> 'reject' OR (reason IS NOT NULL AND length(trim(reason)) > 0))
);

ALTER TABLE bill_items ADD COLUMN gift_event_id uuid;
ALTER TABLE bill_items ADD FOREIGN KEY (branch_id,gift_event_id) REFERENCES item_events(branch_id,id);
CREATE INDEX bill_items_gift ON bill_items(branch_id,gift_event_id) WHERE removed_at IS NULL AND gift_event_id IS NOT NULL;

-- Existing M0 staff/cashiers were assigned by shift only. Preserve those branches as their administrative scope.
INSERT INTO user_branch_access(user_id,branch_id)
SELECT DISTINCT user_id,branch_id FROM shift_assignments ON CONFLICT DO NOTHING;
