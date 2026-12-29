use crate::{
    ApiError, App,
    inventory::access,
    operations::{Page, accessible_branches, page},
};
use axum::{
    Json, Router,
    extract::{
        Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::HeaderMap,
    routing::get,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::FromRow;
use uuid::Uuid;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/reports/revenue", get(revenue))
        .route("/branches/{branch}/reports/inventory", get(inventory))
        .route(
            "/branches/{branch}/reports/inventory/{item}/movements",
            get(stock_ledger),
        )
}

fn validate_period(from: NaiveDate, to: NaiveDate) -> Result<(), ApiError> {
    if from > to || to.succ_opt().is_none() {
        return Err(ApiError::invalid());
    }
    Ok(())
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Group {
    Hour,
    Day,
    Month,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RevenueParams {
    from: NaiveDate,
    to: NaiveDate,
    branch_id: Option<Uuid>,
    group_by: Group,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct RevenueBucket {
    business_date: Option<NaiveDate>,
    hour: Option<i32>,
    month: Option<String>,
    revenue_vnd: String,
    bill_count: i64,
}

async fn revenue(
    State(app): State<App>,
    headers: HeaderMap,
    args: Result<Query<RevenueParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, args.branch_id, true).await?;
    validate_period(args.from, args.to)?;
    let branches: Vec<Uuid> = if let Some(branch) = args.branch_id {
        vec![branch]
    } else {
        accessible_branches(&app.db, &session)
            .await?
            .into_iter()
            .map(|branch| branch.id)
            .collect()
    };
    let group = match args.group_by {
        Group::Hour => "hour",
        Group::Day => "day",
        Group::Month => "month",
    };
    let rows = sqlx::query_as::<_, RevenueBucket>("SELECT
        CASE WHEN $4 <> 'month' THEN business_date END AS business_date,
        CASE WHEN $4 = 'hour' THEN extract(hour FROM closed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::int END AS hour,
        CASE WHEN $4 = 'month' THEN to_char(business_date,'YYYY-MM') END AS month,
        sum(effective_total_vnd)::text AS revenue_vnd,count(*) AS bill_count
        FROM bills WHERE branch_id=ANY($1) AND business_date BETWEEN $2 AND $3 AND status='paid'
        GROUP BY 1,2,3 ORDER BY 1,2,3")
        .bind(&branches).bind(args.from).bind(args.to).bind(group).fetch_all(&app.db).await?;
    let total: i128 = rows
        .iter()
        .map(|row| row.revenue_vnd.parse::<i128>())
        .try_fold(0_i128, |total, value| {
            value
                .ok()
                .and_then(|value| total.checked_add(value))
                .ok_or_else(ApiError::invalid)
        })?;
    Ok(Json(
        json!({"branchIds":branches,"from":args.from,"to":args.to,"groupBy":args.group_by,"totalVnd":total.to_string(),"buckets":rows}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InventoryParams {
    from: NaiveDate,
    to: NaiveDate,
    cursor: Option<Uuid>,
    limit: Option<i64>,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct InventoryRow {
    inventory_item_id: Uuid,
    name: String,
    unit: String,
    opening_qty: String,
    in_qty: String,
    out_qty: String,
    adjustment_qty: String,
    closing_qty: String,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct GiftRow {
    bill_id: Uuid,
    item_name: String,
    quantity: i32,
    status: String,
}

async fn inventory(
    State(app): State<App>,
    headers: HeaderMap,
    route: Result<Path<Uuid>, PathRejection>,
    args: Result<Query<InventoryParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, Some(branch), true).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    validate_period(args.from, args.to)?;
    let limit = args.limit.unwrap_or(30);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::invalid());
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let mut rows = sqlx::query_as::<_, InventoryRow>("WITH period AS (
        SELECT ($2::date+time '01:31') AT TIME ZONE 'Asia/Ho_Chi_Minh' AS starts,
               ($3::date+1+time '01:31') AT TIME ZONE 'Asia/Ho_Chi_Minh' AS ends
        )
        SELECT i.id AS inventory_item_id,i.name,i.unit,
        trim_scale(coalesce(sum(t.delta) FILTER (WHERE t.recorded_at<p.starts OR t.kind='opening'),0))::text AS opening_qty,
        trim_scale(coalesce(sum(t.delta) FILTER (WHERE t.recorded_at>=p.starts AND t.kind='in'),0))::text AS in_qty,
        trim_scale(coalesce(-sum(t.delta) FILTER (WHERE t.recorded_at>=p.starts AND t.kind='out'),0))::text AS out_qty,
        trim_scale(coalesce(sum(t.delta) FILTER (WHERE t.recorded_at>=p.starts AND t.kind='adjustment'),0))::text AS adjustment_qty,
        trim_scale(coalesce(sum(t.delta),0))::text AS closing_qty
        FROM stock_balances b JOIN inventory_items i ON i.id=b.inventory_item_id CROSS JOIN period p
        LEFT JOIN inventory_transactions t ON (t.branch_id,t.inventory_item_id)=(b.branch_id,b.inventory_item_id) AND t.recorded_at<p.ends
        WHERE b.branch_id=$1 AND ($4::uuid IS NULL OR i.id>$4)
        GROUP BY i.id,i.name,i.unit ORDER BY i.id LIMIT $5")
        .bind(branch).bind(args.from).bind(args.to).bind(args.cursor).bind(limit+1).fetch_all(&mut *tx).await?;
    let more = rows.len() > limit as usize;
    rows.truncate(limit as usize);
    let cursor = if more {
        rows.last().map(|row| row.inventory_item_id)
    } else {
        None
    };
    let gifts = sqlx::query_as::<_, GiftRow>("SELECT i.bill_id,i.item_name_snapshot AS item_name,e.affected_quantity AS quantity,
        CASE d.decision WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' ELSE 'pending' END AS status
        FROM item_events e JOIN bill_items i ON (i.branch_id,i.id)=(e.branch_id,e.bill_item_id)
        JOIN bills b ON (b.branch_id,b.id)=(i.branch_id,i.bill_id)
        LEFT JOIN gift_decisions d ON (d.branch_id,d.item_event_id)=(e.branch_id,e.id)
        WHERE e.branch_id=$1 AND e.type='gift'
        AND coalesce(b.business_date, (e.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh' - interval '91 minutes')::date) BETWEEN $2 AND $3
        ORDER BY e.created_at,e.id")
        .bind(branch).bind(args.from).bind(args.to).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"branchId":branch,"from":args.from,"to":args.to,"rows":rows,"gifts":gifts,"page":{"nextCursor":cursor}}),
    ))
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct LedgerRow {
    id: Uuid,
    kind: String,
    delta: String,
    recorded_at: DateTime<Utc>,
    recorded_by_name: String,
    reason: Option<String>,
    stock_count_id: Option<Uuid>,
    count_line_id: Option<Uuid>,
}

async fn stock_ledger(
    State(app): State<App>,
    headers: HeaderMap,
    route: Result<Path<(Uuid, Uuid)>, PathRejection>,
    args: Result<Query<InventoryParams>, QueryRejection>,
) -> Result<Json<Page<LedgerRow>>, ApiError> {
    let Path((branch, item)) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, Some(branch), true).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    validate_period(args.from, args.to)?;
    let limit = args.limit.unwrap_or(30);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::invalid());
    }
    let exists = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS(SELECT 1 FROM stock_balances WHERE branch_id=$1 AND inventory_item_id=$2)",
    )
    .bind(branch)
    .bind(item)
    .fetch_one(&app.db)
    .await?;
    if !exists {
        return Err(ApiError::new(
            axum::http::StatusCode::NOT_FOUND,
            "RESOURCE_NOT_FOUND",
            "Không tìm thấy mặt hàng trong kho chi nhánh",
        ));
    }
    let rows = sqlx::query_as("SELECT t.id,t.kind,trim_scale(t.delta)::text AS delta,t.recorded_at,
        u.display_name AS recorded_by_name,t.reason,l.stock_count_id,l.id AS count_line_id
        FROM inventory_transactions t JOIN users u ON u.id=t.recorded_by
        LEFT JOIN stock_adjustment_decisions d ON (d.branch_id,d.id,d.inventory_item_id)=(t.branch_id,t.adjustment_decision_id,t.inventory_item_id)
        LEFT JOIN stock_count_lines l ON (l.branch_id,l.id)=(d.branch_id,d.line_id)
        WHERE t.branch_id=$1 AND t.inventory_item_id=$2
        AND t.recorded_at>=($3::date+time '01:31') AT TIME ZONE 'Asia/Ho_Chi_Minh'
        AND t.recorded_at<($4::date+1+time '01:31') AT TIME ZONE 'Asia/Ho_Chi_Minh'
        AND ($5::uuid IS NULL OR (t.recorded_at,t.id) > (
            SELECT p.recorded_at,p.id FROM inventory_transactions p WHERE p.branch_id=$1 AND p.inventory_item_id=$2 AND p.id=$5
        )) ORDER BY t.recorded_at,t.id LIMIT $6")
        .bind(branch).bind(item).bind(args.from).bind(args.to).bind(args.cursor).bind(limit+1).fetch_all(&app.db).await?;
    Ok(Json(page(rows, limit as usize, |row: &LedgerRow| row.id)))
}
