use super::{
    IdPath, PageParams, access, conflict, forbidden, invalid, limit, model, not_found, page, path,
    query,
    writes::{self, history, reply, require_open, set_quantity},
};
use crate::commands::{Start, Write};
use crate::{ApiError, ApiJson, App, accounts::Session};
use axum::{
    Json, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::FromRow;
use uuid::Uuid;

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/branches/{branch}/bills/{bill}/adjustments", post(adjust))
        .route(
            "/branches/{branch}/bills/{bill}/items/{item}/events",
            post(record_event),
        )
        .route("/branches/{branch}/bills/{bill}/item-events", get(events))
        .route("/branches/{branch}/approvals", get(approvals))
        .route(
            "/branches/{branch}/gift-events/{event}/decision",
            post(decide),
        )
}

async fn manager(app: &App, headers: &HeaderMap, branch: Uuid) -> Result<Session, ApiError> {
    let session = access(app, headers, branch, false).await?;
    if session.role.can_manage() {
        Ok(session)
    } else {
        Err(forbidden())
    }
}

const CREATED: StatusCode = StatusCode::CREATED;

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Add { menu_item_id: Uuid, quantity: i32 },
    SetQuantity { item_id: Uuid, quantity: i32 },
    Remove { item_id: Uuid },
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Adjustment {
    Modify {
        expected_version: i64,
        reason: String,
        changes: Vec<Change>,
    },
    Cancel {
        expected_version: i64,
        reason: String,
    },
}

fn reason(value: &str) -> Result<&str, ApiError> {
    let value = value.trim();
    if (1..=1000).contains(&value.chars().count()) {
        Ok(value)
    } else {
        Err(invalid("INVALID_BUSINESS_INPUT", "Cần nhập lý do hợp lệ"))
    }
}

async fn adjust(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Adjustment>,
) -> Result<Response, ApiError> {
    let (branch, id) = path(route)?;
    let session = manager(&app, &headers, branch).await?;
    let mut command = match Start::authorized(
        &app,
        &headers,
        branch,
        session,
        "paid_bill_adjusted",
        (id, &body),
    )
    .await?
    {
        Start::Action(command) => command,
        Start::Cached(body) => return Ok(reply(CREATED, body)),
    };
    let (version, why, changes) = match body {
        Adjustment::Modify {
            expected_version,
            reason,
            changes,
        } => (expected_version, reason, Some(changes)),
        Adjustment::Cancel {
            expected_version,
            reason,
        } => (expected_version, reason, None),
    };
    let why = reason(&why)?;
    let before = command.lock_bill(id, true).await?;
    if before.row.status != "paid" {
        return Err(conflict("BILL_NOT_PAID", "Chỉ sửa hoặc hủy bill đã chốt"));
    }
    if before.row.version != version {
        return Err(conflict(
            "BILL_VERSION_CONFLICT",
            "Bill đã thay đổi, vui lòng tải lại",
        ));
    }
    let action = if let Some(changes) = changes {
        if !(1..=100).contains(&changes.len()) {
            return Err(invalid(
                "INVALID_BUSINESS_INPUT",
                "Cần nhập các thay đổi trên bill",
            ));
        }
        for change in changes {
            apply_change(&mut command, id, change).await?;
        }
        model::recalculate(&mut command.tx, branch, id).await?;
        "modify"
    } else {
        sqlx::query("UPDATE bills SET status='cancelled',effective_total_vnd=0,version=version+1 WHERE id=$1")
            .bind(id).execute(&mut *command.tx).await?;
        "cancel"
    };
    let after = model::bill(&mut command.tx, branch, id, "").await?;
    let revision = history(&mut command, action, &before, &after, Some(why)).await?;
    command
        .finish(
            "bill",
            id,
            CREATED,
            json!({"bill": after, "revision": revision}),
        )
        .await
}

async fn apply_change(command: &mut Write, bill: Uuid, change: Change) -> Result<(), ApiError> {
    let branch = command.branch;
    match change {
        Change::Add {
            menu_item_id,
            quantity,
        } => {
            let item = model::menu_item(&mut command.tx, branch, menu_item_id).await?;
            model::add_menu_to_bill(&mut command.tx, branch, bill, &item, quantity).await
        }
        Change::SetQuantity { item_id, quantity } => {
            let bill = model::bill(&mut command.tx, branch, bill, "").await?;
            let item = bill
                .items
                .iter()
                .find(|item| item.id == item_id)
                .ok_or_else(not_found)?;
            if item.is_gift && quantity > item.quantity {
                return Err(invalid(
                    "INVALID_BUSINESS_INPUT",
                    "Không tăng số lượng dòng món tặng đã chốt",
                ));
            }
            set_quantity(&mut command.tx, item, quantity).await
        }
        Change::Remove { item_id } => {
            let result = sqlx::query("UPDATE bill_items SET removed_at=now() WHERE branch_id=$1 AND bill_id=$2 AND id=$3 AND removed_at IS NULL")
                .bind(branch).bind(bill).bind(item_id).execute(&mut *command.tx).await?;
            if result.rows_affected() != 1 {
                return Err(not_found());
            }
            Ok(())
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum EventInput {
    Gift {
        expected_version: i64,
        quantity: i32,
        reason_code: String,
        note: Option<String>,
    },
    Defect {
        expected_version: i64,
        quantity: i32,
        reason_code: String,
        note: Option<String>,
        resolution: Option<Resolution>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Resolution {
    Remake,
    Replace,
    Other,
}
impl Resolution {
    fn code(&self) -> &'static str {
        match self {
            Self::Remake => "remake",
            Self::Replace => "replace",
            Self::Other => "other",
        }
    }
}

async fn record_event(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid, Uuid)>,
    ApiJson(body): ApiJson<EventInput>,
) -> Result<Response, ApiError> {
    let (branch, bill_id, item_id) = path(route)?;
    let mut command = match writes::begin(
        &app,
        &headers,
        branch,
        false,
        "bill_item_event",
        (bill_id, item_id, &body),
    )
    .await?
    {
        Start::Action(command) => command,
        Start::Cached(body) => return Ok(reply(CREATED, body)),
    };
    let (kind, version, quantity, reason_code, note, resolution) = match body {
        EventInput::Gift {
            expected_version,
            quantity,
            reason_code,
            note,
        } => ("gift", expected_version, quantity, reason_code, note, None),
        EventInput::Defect {
            expected_version,
            quantity,
            reason_code,
            note,
            resolution,
        } => (
            "defect",
            expected_version,
            quantity,
            reason_code,
            note,
            resolution,
        ),
    };
    let bill = command.lock_bill(bill_id, true).await?;
    require_open(&bill.row, version)?;
    let item = bill
        .items
        .iter()
        .find(|item| item.id == item_id)
        .ok_or_else(not_found)?;
    let code = reason_code.trim();
    if !(1..=item.quantity).contains(&quantity)
        || !(1..=128).contains(&code.chars().count())
        || note.as_ref().is_some_and(|v| v.chars().count() > 1000)
        || (kind == "gift" && item.is_gift)
    {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Số lượng hoặc lý do món tặng/lỗi không hợp lệ",
        ));
    }
    let event = Uuid::new_v4();
    let event_item = if kind == "gift" && quantity < item.quantity {
        let gift_item = Uuid::new_v4();
        set_quantity(&mut command.tx, item, item.quantity - quantity).await?;
        sqlx::query("INSERT INTO bill_items (id,branch_id,bill_id,branch_menu_item_id,source_bill_item_id,item_name_snapshot,unit_price_vnd,quantity,is_gift,line_total_vnd)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,0)")
            .bind(gift_item).bind(branch).bind(bill_id).bind(item.branch_menu_item_id).bind(item.id).bind(&item.name)
            .bind(item.unit_price_vnd).bind(quantity).execute(&mut *command.tx).await?;
        gift_item
    } else {
        item_id
    };
    let resolution = resolution.as_ref().map(Resolution::code);
    sqlx::query("INSERT INTO item_events(id,branch_id,bill_item_id,type,reason_code,note,resolution,affected_quantity,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)")
        .bind(event).bind(branch).bind(event_item).bind(kind).bind(code).bind(&note).bind(resolution).bind(quantity).bind(command.actor)
        .execute(&mut *command.tx).await?;
    if kind == "gift" {
        sqlx::query(
            "UPDATE bill_items SET is_gift=true,line_total_vnd=0,gift_event_id=$1 WHERE id=$2",
        )
        .bind(event)
        .bind(event_item)
        .execute(&mut *command.tx)
        .await?;
    }
    model::recalculate(&mut command.tx, branch, bill_id).await?;
    let after = model::bill(&mut command.tx, branch, bill_id, "").await?;
    let event = json!({"id":event,"itemId":event_item,"type":kind,"quantity":quantity,"reasonCode":code,
        "note":note,"resolution":resolution,"status":if kind == "gift" {"pending"} else {"recorded"}});
    command
        .finish(
            "bill",
            bill_id,
            CREATED,
            json!({"event":event,"bill":after}),
        )
        .await
}

const EVENT_STATUS: &str =
    "CASE WHEN d.decision='approve' THEN 'approved' WHEN d.decision='reject' THEN 'rejected'
    WHEN e.type='gift' THEN 'pending' ELSE 'recorded' END";

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct ItemEvent {
    id: Uuid,
    item_id: Uuid,
    r#type: String,
    quantity: i32,
    reason_code: String,
    note: Option<String>,
    resolution: Option<String>,
    status: String,
}

async fn events(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    args: Result<Query<PageParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let (branch, bill) = path(route)?;
    super::read_bill(&app, &headers, branch, bill).await?;
    let args = query(args)?;
    let limit = limit(args.limit)?;
    let rows = sqlx::query_as::<_, ItemEvent>(&format!("SELECT e.id,e.bill_item_id AS item_id,e.type,e.affected_quantity AS quantity,
        e.reason_code,e.note,e.resolution,{EVENT_STATUS} AS status FROM item_events e
        JOIN bill_items i ON i.branch_id=e.branch_id AND i.id=e.bill_item_id
        LEFT JOIN gift_decisions d ON d.item_event_id=e.id WHERE e.branch_id=$1
        AND (i.bill_id=$2 OR EXISTS (SELECT 1 FROM bill_items j WHERE j.branch_id=$1 AND j.bill_id=$2 AND j.gift_event_id=e.id))
        AND ($3::uuid IS NULL OR e.id>$3) ORDER BY e.id LIMIT $4"))
        .bind(branch).bind(bill).bind(args.cursor).bind(limit+1).fetch_all(&app.db).await?;
    Ok(page(rows, limit, |row| row.id))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApprovalParams {
    kind: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
    cursor: Option<Uuid>,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Approval {
    target_id: Uuid,
    kind: String,
    status: String,
    created_at: DateTime<Utc>,
    bill_id: Option<Uuid>,
    inventory_item_id: Option<Uuid>,
}

async fn approvals(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<Uuid>,
    args: Result<Query<ApprovalParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let branch = path(route)?;
    manager(&app, &headers, branch).await?;
    let args = query(args)?;
    let limit = limit(args.limit)?;
    if args
        .kind
        .as_deref()
        .is_some_and(|k| !matches!(k, "gift" | "stock_adjustment"))
        || args
            .status
            .as_deref()
            .is_some_and(|s| !matches!(s, "pending" | "approved" | "rejected"))
    {
        return Err(ApiError::invalid());
    }
    let rows = sqlx::query_as::<_, Approval>(&format!("SELECT * FROM (
        SELECT e.id AS target_id,'gift' AS kind,{EVENT_STATUS} AS status,e.created_at,i.bill_id,
          NULL::uuid AS inventory_item_id FROM item_events e JOIN bill_items i ON i.branch_id=e.branch_id AND i.id=e.bill_item_id
          LEFT JOIN gift_decisions d ON d.item_event_id=e.id WHERE e.branch_id=$1 AND e.type='gift'
        UNION ALL
        SELECT l.id,'stock_adjustment',CASE d.decision WHEN 'approve' THEN 'approved'
          WHEN 'reject' THEN 'rejected' ELSE 'pending' END,c.created_at,NULL::uuid,l.inventory_item_id
          FROM stock_count_lines l JOIN stock_counts c ON (c.branch_id,c.id)=(l.branch_id,l.stock_count_id)
          LEFT JOIN stock_adjustment_decisions d ON (d.branch_id,d.line_id)=(l.branch_id,l.id)
          WHERE l.branch_id=$1 AND l.variance<>0
        ) approvals WHERE ($2::text IS NULL OR kind=$2) AND ($3::text IS NULL OR status=$3)
          AND ($4::uuid IS NULL OR target_id>$4) ORDER BY target_id LIMIT $5"))
        .bind(branch).bind(args.kind).bind(args.status).bind(args.cursor).bind(limit+1).fetch_all(&app.db).await?;
    Ok(page(rows, limit, |row| row.target_id))
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "decision", rename_all = "lowercase", deny_unknown_fields)]
enum Decision {
    Approve { reason: Option<String> },
    Reject { reason: String },
}

async fn decide(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Decision>,
) -> Result<Response, ApiError> {
    let (branch, event) = path(route)?;
    let session = manager(&app, &headers, branch).await?;
    let mut command = match Start::authorized(
        &app,
        &headers,
        branch,
        session,
        "gift_decided",
        (event, &body),
    )
    .await?
    {
        Start::Action(command) => command,
        Start::Cached(body) => return Ok(reply(CREATED, body)),
    };
    let (action, why) = match &body {
        Decision::Approve { reason: why } => ("approve", why.as_deref().map(reason).transpose()?),
        Decision::Reject { reason: why } => ("reject", Some(reason(why)?)),
    };
    let (origin, table): (Uuid, Option<Uuid>) = sqlx::query_as("SELECT b.id,b.table_id FROM item_events e JOIN bill_items i
        ON i.branch_id=e.branch_id AND i.id=e.bill_item_id JOIN bills b ON b.branch_id=i.branch_id AND b.id=i.bill_id
        WHERE e.branch_id=$1 AND e.id=$2 AND e.type='gift'")
        .bind(branch).bind(event).fetch_optional(&mut *command.tx).await?.ok_or_else(not_found)?;
    if let Some(table) = table {
        model::lock_table(&mut command.tx, branch, table).await?;
    }
    let id = Uuid::new_v4();
    let at: DateTime<Utc> = sqlx::query_scalar(
        "INSERT INTO gift_decisions(id,branch_id,item_event_id,decision,reason,decided_by)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(item_event_id) DO NOTHING RETURNING decided_at",
    )
    .bind(id)
    .bind(branch)
    .bind(event)
    .bind(action)
    .bind(why)
    .bind(command.actor)
    .fetch_optional(&mut *command.tx)
    .await?
    .ok_or_else(|| {
        conflict(
            "DECISION_ALREADY_RECORDED",
            "Món tặng đã được duyệt hoặc từ chối",
        )
    })?;
    if action == "reject" {
        // Table lock serializes this with checkout/split; individual bill locks protect against line edits.
        let affected = sqlx::query_scalar::<_, Uuid>("SELECT b.id FROM bills b WHERE b.branch_id=$1 AND b.status='open'
            AND EXISTS (SELECT 1 FROM bill_items i WHERE i.branch_id=$1 AND i.bill_id=b.id AND i.gift_event_id=$2
              AND i.removed_at IS NULL AND i.is_gift) ORDER BY b.id FOR UPDATE")
            .bind(branch).bind(event).fetch_all(&mut *command.tx).await?;
        for bill in affected {
            sqlx::query("UPDATE bill_items SET is_gift=false,line_total_vnd=unit_price_vnd*quantity
                WHERE branch_id=$1 AND bill_id=$2 AND gift_event_id=$3 AND removed_at IS NULL AND is_gift")
                .bind(branch).bind(bill).bind(event).execute(&mut *command.tx).await?;
            model::recalculate(&mut command.tx, branch, bill).await?;
        }
    }
    let decision = json!({"id":id,"targetId":event,"decision":action,"reason":why,"decidedBy":command.actor,"decidedAt":at});
    command.finish("bill", origin, CREATED, decision).await
}
