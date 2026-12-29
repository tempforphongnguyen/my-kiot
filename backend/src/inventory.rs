use crate::{
    ApiError, ApiJson, App,
    accounts::{Session, authenticate, require_full},
    commands::{Start, Write, reply},
    operations::{Page, PageQuery, page, require_branch},
};
use axum::{
    Json, Router,
    extract::{
        Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    response::Response,
    routing::{get, post},
};
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

type ParsedPath<T> = Result<Path<T>, PathRejection>;
type ParsedQuery<T> = Result<Query<T>, QueryRejection>;
const CREATED: StatusCode = StatusCode::CREATED;
const MAX_SCALED: i64 = 999_999_999_999_999_999;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/branches/{branch}/inventory/balances", get(balances))
        .route("/branches/{branch}/inventory/movements", post(move_stock))
        .route(
            "/branches/{branch}/inventory/counts",
            get(count_history).post(record_count),
        )
        .route(
            "/branches/{branch}/inventory/count-lines/{line}/decision",
            post(decide),
        )
}

pub(crate) async fn access(
    app: &App,
    headers: &HeaderMap,
    branch: Option<Uuid>,
    manager: bool,
) -> Result<Session, ApiError> {
    let session = authenticate(app, headers).await?;
    require_full(&session)?;
    if let Some(branch) = branch {
        require_branch(&app.db, &session, branch).await?;
    }
    if !session.role.can_collect() || (manager && !session.role.can_manage()) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "ACTION_FORBIDDEN",
            "Không có quyền thực hiện",
        ));
    }
    Ok(session)
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy mặt hàng hoặc dòng kiểm kho",
    )
}

fn conflict(code: &'static str, title: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code, title)
}

fn invalid(title: &'static str) -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "INVALID_BUSINESS_INPUT",
        title,
    )
}

fn reason(value: Option<&str>) -> Result<Option<&str>, ApiError> {
    let value = value.map(str::trim);
    if value.is_some_and(|s| !(1..=1000).contains(&s.chars().count())) {
        return Err(invalid("Lý do phải có từ 1 đến 1000 ký tự"));
    }
    Ok(value)
}

// Work in thousandths so no conversion through floating point can change stock.
fn quantity(value: &str) -> Result<i64, ApiError> {
    let (whole, fraction) = value
        .split_once('.')
        .map_or((value, None), |(a, b)| (a, Some(b)));
    if !(1..=15).contains(&whole.len())
        || (whole.len() > 1 && whole.starts_with('0'))
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || fraction
            .is_some_and(|f| !(1..=3).contains(&f.len()) || !f.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(invalid(
            "Số lượng phải không âm và có tối đa 3 chữ số thập phân",
        ));
    }
    let whole = whole.parse::<i64>().map_err(|_| ApiError::invalid())?;
    let fraction = fraction.unwrap_or("");
    let scaled_fraction =
        fraction.parse::<i64>().unwrap_or(0) * 10_i64.pow(3 - fraction.len() as u32);
    Ok(whole * 1000 + scaled_fraction)
}

fn decimal(value: i64) -> String {
    let absolute = value.unsigned_abs();
    let formatted = format!("{}.{:03}", absolute / 1000, absolute % 1000);
    let digits = formatted.trim_end_matches('0').trim_end_matches('.');
    if value < 0 {
        format!("-{digits}")
    } else {
        digits.into()
    }
}

fn business_date(at: DateTime<Utc>) -> Result<NaiveDate, ApiError> {
    let local = at.with_timezone(&FixedOffset::east_opt(7 * 3600).expect("Vietnam offset"));
    Ok(local
        .checked_sub_signed(Duration::minutes(91))
        .ok_or_else(ApiError::invalid)?
        .date_naive())
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Balance {
    inventory_item_id: Uuid,
    code: String,
    name: String,
    unit: String,
    on_hand: String,
    updated_at: DateTime<Utc>,
    #[serde(skip)]
    allows_fraction: bool,
}

const BALANCES: &str = "SELECT b.inventory_item_id,i.code,i.name,i.unit,i.allows_fraction,
    trim_scale(b.on_hand)::text AS on_hand,b.updated_at
    FROM stock_balances b JOIN inventory_items i ON i.id=b.inventory_item_id
    WHERE b.branch_id=$1";

async fn balances(
    State(app): State<App>,
    headers: HeaderMap,
    route: ParsedPath<Uuid>,
    args: ParsedQuery<PageQuery>,
) -> Result<Json<Page<Balance>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, Some(branch), false).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let limit = args.limit()?;
    let rows = sqlx::query_as::<_, Balance>(&format!(
        "{BALANCES} AND i.active AND ($2::uuid IS NULL OR b.inventory_item_id>$2) ORDER BY b.inventory_item_id LIMIT $3"
    ))
    .bind(branch).bind(args.cursor).bind(limit as i64 + 1).fetch_all(&app.db).await?;
    Ok(Json(page(rows, limit, |row| row.inventory_item_id)))
}

async fn lock_balance(
    db: &mut PgConnection,
    branch: Uuid,
    item: Uuid,
) -> Result<Balance, ApiError> {
    sqlx::query_as::<_, Balance>(&format!(
        "{BALANCES} AND b.inventory_item_id=$2 AND i.active FOR UPDATE OF b"
    ))
    .bind(branch)
    .bind(item)
    .fetch_optional(db)
    .await?
    .ok_or_else(not_found)
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    In,
    Out,
}

impl Direction {
    fn code(self) -> &'static str {
        match self {
            Self::In => "in",
            Self::Out => "out",
        }
    }
    fn delta(self, amount: i64) -> i64 {
        match self {
            Self::In => amount,
            Self::Out => -amount,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Movement {
    inventory_item_id: Uuid,
    direction: Direction,
    quantity: String,
    reason: Option<String>,
}

fn check_unit(balance: &Balance, amount: i64) -> Result<(), ApiError> {
    if !balance.allows_fraction && amount % 1000 != 0 {
        return Err(invalid("Mặt hàng này chỉ dùng số lượng nguyên"));
    }
    Ok(())
}

struct MovementSource<'a> {
    kind: &'static str,
    reason: Option<&'a str>,
    decision: Option<Uuid>,
}

async fn post_movement(
    command: &mut Write,
    balance: &mut Balance,
    delta: i64,
    source: MovementSource<'_>,
) -> Result<(Uuid, DateTime<Utc>), ApiError> {
    let next = quantity(&balance.on_hand)? + delta;
    if next < 0 {
        return Err(conflict(
            "STOCK_INSUFFICIENT",
            "Không đủ tồn kho. Vui lòng kiểm lại số lượng",
        ));
    }
    if next > MAX_SCALED {
        return Err(invalid("Số tồn vượt giới hạn cho phép"));
    }
    let id = Uuid::new_v4();
    let at = Utc::now();
    let on_hand = decimal(next);
    sqlx::query("UPDATE stock_balances SET on_hand=$3::text::numeric,updated_at=$4 WHERE branch_id=$1 AND inventory_item_id=$2")
        .bind(command.branch).bind(balance.inventory_item_id).bind(&on_hand).bind(at).execute(&mut *command.tx).await?;
    sqlx::query("INSERT INTO inventory_transactions(id,branch_id,inventory_item_id,kind,delta,recorded_at,recorded_by,reason,adjustment_decision_id)
        VALUES($1,$2,$3,$4,$5::text::numeric,$6,$7,$8,$9)")
        .bind(id).bind(command.branch).bind(balance.inventory_item_id).bind(source.kind).bind(decimal(delta))
        .bind(at).bind(command.actor).bind(source.reason).bind(source.decision).execute(&mut *command.tx).await?;
    balance.on_hand = on_hand;
    balance.updated_at = at;
    Ok((id, at))
}

async fn move_stock(
    State(app): State<App>,
    headers: HeaderMap,
    route: ParsedPath<Uuid>,
    ApiJson(body): ApiJson<Movement>,
) -> Result<Response, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, Some(branch), false).await?;
    let mut command =
        match Start::authorized(&app, &headers, branch, session, "inventory_moved", &body).await? {
            Start::Action(command) => command,
            Start::Cached(body) => return Ok(reply(CREATED, body)),
        };
    let amount = quantity(&body.quantity)?;
    if amount == 0 {
        return Err(invalid("Số lượng nhập hoặc xuất phải lớn hơn 0"));
    }
    let mut balance = lock_balance(&mut command.tx, branch, body.inventory_item_id).await?;
    check_unit(&balance, amount)?;
    let delta = body.direction.delta(amount);
    let kind = body.direction.code();
    let source = MovementSource {
        kind,
        reason: reason(body.reason.as_deref())?,
        decision: None,
    };
    let (id, at) = post_movement(&mut command, &mut balance, delta, source).await?;
    command
        .finish(
            "inventory_transaction",
            id,
            CREATED,
            json!({
                "id":id,"direction":kind,"delta":decimal(delta),"recordedAt":at,"balance":balance
            }),
        )
        .await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CountInput {
    counted_at: DateTime<Utc>,
    lines: Vec<CountLine>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CountLine {
    inventory_item_id: Uuid,
    expected_book_qty: String,
    counted_qty: String,
    reason: Option<String>,
}

async fn record_count(
    State(app): State<App>,
    headers: HeaderMap,
    route: ParsedPath<Uuid>,
    ApiJson(mut body): ApiJson<CountInput>,
) -> Result<Response, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, Some(branch), false).await?;
    let mut command =
        match Start::authorized(&app, &headers, branch, session, "stock_counted", &body).await? {
            Start::Action(command) => command,
            Start::Cached(body) => return Ok(reply(CREATED, body)),
        };
    if !(1..=300).contains(&body.lines.len()) || body.counted_at > Utc::now() {
        return Err(invalid(
            "Phiếu cần 1 đến 300 mặt hàng và giờ đếm không được ở tương lai",
        ));
    }
    // Acquire balances in a stable order when one count covers multiple items.
    body.lines
        .sort_unstable_by_key(|line| line.inventory_item_id);
    if body
        .lines
        .windows(2)
        .any(|pair| pair[0].inventory_item_id == pair[1].inventory_item_id)
    {
        return Err(invalid("Không được lặp mặt hàng trong phiếu kiểm kho"));
    }
    let id = Uuid::new_v4();
    let date = business_date(body.counted_at)?;
    sqlx::query("INSERT INTO stock_counts(id,branch_id,counted_at,business_date,counted_by) VALUES($1,$2,$3,$4,$5)")
        .bind(id).bind(branch).bind(body.counted_at).bind(date).bind(command.actor).execute(&mut *command.tx).await?;
    let mut lines = Vec::with_capacity(body.lines.len());
    for line in body.lines {
        lines.push(save_count_line(&mut command, id, line).await?);
    }
    command
        .finish(
            "stock_count",
            id,
            CREATED,
            json!({
                "id":id,"countedAt":body.counted_at,"businessDate":date,"lines":lines
            }),
        )
        .await
}

const PENDING_LINES: &str = "SELECT l.id FROM stock_count_lines l
    WHERE l.branch_id=$1 AND l.inventory_item_id=$2 AND l.variance<>0
    AND NOT EXISTS(SELECT 1 FROM stock_adjustment_decisions d WHERE d.line_id=l.id)";
async fn save_count_line(
    command: &mut Write,
    count: Uuid,
    line: CountLine,
) -> Result<Value, ApiError> {
    let balance = lock_balance(&mut command.tx, command.branch, line.inventory_item_id).await?;
    let book = quantity(&balance.on_hand)?;
    if quantity(&line.expected_book_qty)? != book {
        return Err(conflict(
            "STOCK_BALANCE_CHANGED",
            "Tồn ghi nhận đã thay đổi. Vui lòng kiểm lại và nhập số đếm",
        ));
    }
    let counted = quantity(&line.counted_qty)?;
    check_unit(&balance, counted)?;
    let variance = counted - book;
    let why = reason(line.reason.as_deref())?;
    if variance != 0 && why.is_none() {
        return Err(invalid("Cần ghi lý do khi số đếm lệch tồn ghi nhận"));
    }
    // Count and decision paths both hold this item's balance lock before checking pending rows.
    if variance != 0
        && sqlx::query_scalar::<_, Uuid>(&format!("{PENDING_LINES} LIMIT 1"))
            .bind(command.branch)
            .bind(line.inventory_item_id)
            .fetch_optional(&mut *command.tx)
            .await?
            .is_some()
    {
        return Err(conflict(
            "STOCK_COUNT_PENDING",
            "Mặt hàng đã có chênh lệch chờ duyệt. Hãy xử lý dòng cũ trước",
        ));
    }
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO stock_count_lines(id,branch_id,stock_count_id,inventory_item_id,book_qty,counted_qty,reason)
        VALUES($1,$2,$3,$4,$5::text::numeric,$6::text::numeric,$7)")
        .bind(id).bind(command.branch).bind(count).bind(line.inventory_item_id)
        .bind(&balance.on_hand).bind(decimal(counted)).bind(why).execute(&mut *command.tx).await?;
    Ok(
        json!({"id":id,"inventoryItemId":line.inventory_item_id,"bookQty":balance.on_hand,
        "countedQty":decimal(counted),"variance":decimal(variance),"reason":why,
        "status":if variance == 0 { "matched" } else { "pending" }}),
    )
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct CountHistoryLine {
    id: Uuid,
    stock_count_id: Uuid,
    inventory_item_id: Uuid,
    name: String,
    unit: String,
    book_qty: String,
    counted_qty: String,
    variance: String,
    current_qty: String,
    projected_qty: String,
    reason: Option<String>,
    status: String,
    counted_by: Uuid,
    counted_at: DateTime<Utc>,
    business_date: NaiveDate,
    pending_siblings: i64,
    counted_by_name: String,
    decided_by_name: Option<String>,
    decided_by: Option<Uuid>,
    decided_at: Option<DateTime<Utc>>,
    decision_reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryParams {
    cursor: Option<Uuid>,
    limit: Option<usize>,
    stock_count_id: Option<Uuid>,
    status: Option<String>,
}

async fn count_history(
    State(app): State<App>,
    headers: HeaderMap,
    route: ParsedPath<Uuid>,
    args: ParsedQuery<HistoryParams>,
) -> Result<Json<Page<CountHistoryLine>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, Some(branch), false).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let limit = args.limit.unwrap_or(30);
    if !(1..=100).contains(&limit)
        || args
            .status
            .as_deref()
            .is_some_and(|s| !matches!(s, "matched" | "pending" | "approved" | "rejected"))
    {
        return Err(ApiError::invalid());
    }
    let rows = sqlx::query_as::<_, CountHistoryLine>("SELECT * FROM (
        SELECT l.id,l.stock_count_id,l.inventory_item_id,i.name,i.unit,
        trim_scale(l.book_qty)::text AS book_qty,trim_scale(l.counted_qty)::text AS counted_qty,
        trim_scale(l.variance)::text AS variance,trim_scale(b.on_hand)::text AS current_qty,
        trim_scale(b.on_hand+l.variance)::text AS projected_qty,l.reason,
        CASE WHEN l.variance=0 THEN 'matched' WHEN d.decision='approve' THEN 'approved'
             WHEN d.decision='reject' THEN 'rejected' ELSE 'pending' END AS status,
        c.counted_by,c.counted_at,c.business_date,d.decided_by,d.decided_at,d.reason AS decision_reason,
        counter.display_name AS counted_by_name, approver.display_name AS decided_by_name,
        CASE WHEN l.variance<>0 AND d.id IS NULL THEN (
          SELECT count(*) FROM stock_count_lines other
          WHERE other.branch_id=l.branch_id AND other.inventory_item_id=l.inventory_item_id AND other.variance<>0
            AND other.id<>l.id AND NOT EXISTS(SELECT 1 FROM stock_adjustment_decisions od WHERE od.line_id=other.id)
        ) ELSE 0 END AS pending_siblings
        FROM stock_count_lines l JOIN stock_counts c ON (c.branch_id,c.id)=(l.branch_id,l.stock_count_id)
        JOIN stock_balances b ON (b.branch_id,b.inventory_item_id)=(l.branch_id,l.inventory_item_id)
        JOIN inventory_items i ON i.id=l.inventory_item_id
        LEFT JOIN stock_adjustment_decisions d ON (d.branch_id,d.line_id)=(l.branch_id,l.id)
        JOIN users counter ON counter.id=c.counted_by
        LEFT JOIN users approver ON approver.id=d.decided_by
        WHERE l.branch_id=$1 AND ($2::uuid IS NULL OR l.id>$2) AND ($5::uuid IS NULL OR c.id=$5)
        ) history WHERE ($3::text IS NULL OR status=$3) ORDER BY id LIMIT $4")
        .bind(branch).bind(args.cursor).bind(args.status).bind(limit as i64 + 1).bind(args.stock_count_id).fetch_all(&app.db).await?;
    Ok(Json(page(rows, limit, |row| row.id)))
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
    route: ParsedPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Decision>,
) -> Result<Response, ApiError> {
    let Path((branch, line)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, Some(branch), true).await?;
    let mut command = match Start::authorized(
        &app,
        &headers,
        branch,
        session,
        "stock_adjustment_decided",
        (line, &body),
    )
    .await?
    {
        Start::Action(command) => command,
        Start::Cached(body) => return Ok(reply(CREATED, body)),
    };
    let (action, why) = match &body {
        Decision::Approve { reason: why } => ("approve", reason(why.as_deref())?),
        Decision::Reject { reason: why } => ("reject", reason(Some(why))?),
    };
    let (item, variance): (Uuid, i64) = sqlx::query_as(
        "SELECT inventory_item_id,(variance*1000)::bigint
        FROM stock_count_lines WHERE branch_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(branch)
    .bind(line)
    .fetch_optional(&mut *command.tx)
    .await?
    .ok_or_else(not_found)?;
    if variance == 0 {
        return Err(invalid("Dòng kiểm khớp không cần duyệt"));
    }
    let mut balance = lock_balance(&mut command.tx, branch, item).await?;
    let pending = sqlx::query_scalar::<_, Uuid>(&format!("{PENDING_LINES} LIMIT 2"))
        .bind(branch)
        .bind(item)
        .fetch_all(&mut *command.tx)
        .await?;
    if action == "approve" && pending.len() > 1 {
        // Preserve imported/legacy duplicates and let the reviewer reject them with a reason.
        let already_decided = sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS(SELECT 1 FROM stock_adjustment_decisions WHERE line_id=$1)",
        )
        .bind(line)
        .fetch_one(&mut *command.tx)
        .await?;
        if already_decided {
            return Err(conflict(
                "DECISION_ALREADY_RECORDED",
                "Chênh lệch này đã được duyệt hoặc từ chối",
            ));
        }
        return Err(conflict(
            "STOCK_COUNT_REVIEW_REQUIRED",
            "Có nhiều dòng chờ cùng mặt hàng. Hãy từ chối các dòng trùng trước khi duyệt",
        ));
    }
    let id = Uuid::new_v4();
    let at: DateTime<Utc> = sqlx::query_scalar("INSERT INTO stock_adjustment_decisions(id,branch_id,line_id,inventory_item_id,decision,reason,decided_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(line_id) DO NOTHING RETURNING decided_at")
        .bind(id).bind(branch).bind(line).bind(item).bind(action).bind(why).bind(command.actor)
        .fetch_optional(&mut *command.tx).await?.ok_or_else(|| {
            conflict("DECISION_ALREADY_RECORDED", "Chênh lệch này đã được duyệt hoặc từ chối")
        })?;
    let movement = if action == "approve" {
        let source = MovementSource {
            kind: "adjustment",
            reason: why,
            decision: Some(id),
        };
        Some(
            post_movement(&mut command, &mut balance, variance, source)
                .await?
                .0,
        )
    } else {
        None
    };
    let decision = json!({"id":id,"targetId":line,"decision":action,"reason":why,"decidedBy":command.actor,"decidedAt":at});
    command
        .finish(
            "stock_adjustment_decision",
            id,
            CREATED,
            json!({"decision":decision,"balance":balance,"movementId":movement}),
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantities_round_trip_without_rounding() {
        for (value, scaled, displayed) in [
            ("0", 0, "0"),
            ("28.010", 28010, "28.01"),
            ("999999999999999.999", MAX_SCALED, "999999999999999.999"),
        ] {
            assert_eq!(quantity(value).ok(), Some(scaled));
            assert_eq!(decimal(scaled), displayed);
        }
        for invalid in ["", "-1", "1e2", "1.", "1.0001", "01", "1000000000000000"] {
            assert!(quantity(invalid).is_err());
        }
        assert_eq!(decimal(-1001), "-1.001");
    }
}
