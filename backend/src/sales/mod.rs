mod exceptions;
mod model;
mod pdf;
mod writes;

use crate::{
    ApiError, App,
    accounts::{Session, authenticate, require_full},
    operations::{Role, require_branch},
};
use axum::{
    Json, Router,
    extract::{
        Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use chrono::{DateTime, NaiveDate, Utc};
use model::{BILL_COLUMNS, Bill, BillRow, MENU_SQL, Menu};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::FromRow;
use uuid::Uuid;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .merge(exceptions::routes())
        .route("/branches/{branch}/menu", get(menu))
        .route("/branches/{branch}/backfill-menu", get(backfill_menu))
        .route("/branches/{branch}/bills", get(list).post(writes::open))
        .route("/branches/{branch}/bills/{bill}", get(detail))
        .route(
            "/branches/{branch}/bills/{bill}/items",
            post(writes::add_item),
        )
        .route(
            "/branches/{branch}/bills/{bill}/items/{item}",
            patch(writes::change_item),
        )
        .route(
            "/branches/{branch}/bills/{bill}/cancel-empty",
            post(writes::cancel_empty),
        )
        .route("/branches/{branch}/bills/{bill}/preview", get(preview))
        .route(
            "/branches/{branch}/bills/{bill}/preview.pdf",
            get(preview_pdf),
        )
        .route(
            "/branches/{branch}/bills/{bill}/splits",
            post(writes::split),
        )
        .route(
            "/branches/{branch}/bills/{bill}/cash-payment",
            post(writes::collect),
        )
        .route("/branches/{branch}/backfill-bills", post(writes::backfill))
        .route("/branches/{branch}/bills/{bill}/history", get(history))
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy tài nguyên",
    )
}
fn invalid(code: &'static str, title: &'static str) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, code, title)
}
fn conflict(code: &'static str, title: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code, title)
}
fn forbidden() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "ACTION_FORBIDDEN",
        "Không có quyền thực hiện",
    )
}

async fn access(
    app: &App,
    headers: &HeaderMap,
    branch: Uuid,
    cashier: bool,
) -> Result<Session, ApiError> {
    let session = authenticate(app, headers).await?;
    require_full(&session)?;
    require_branch(&app.db, &session, branch).await?;
    if cashier && !session.role.can_collect() {
        return Err(forbidden());
    }
    Ok(session)
}

type IdPath<T> = Result<Path<T>, PathRejection>;
fn path<T>(value: IdPath<T>) -> Result<T, ApiError> {
    value
        .map(|Path(value)| value)
        .map_err(|_| ApiError::invalid())
}
fn query<T>(value: Result<Query<T>, QueryRejection>) -> Result<T, ApiError> {
    value
        .map(|Query(value)| value)
        .map_err(|_| ApiError::invalid())
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PageParams {
    limit: Option<i64>,
    cursor: Option<Uuid>,
}

fn limit(value: Option<i64>) -> Result<i64, ApiError> {
    let value = value.unwrap_or(30);
    if (1..=100).contains(&value) {
        Ok(value)
    } else {
        Err(ApiError::invalid())
    }
}

fn page<T: Serialize>(mut items: Vec<T>, limit: i64, key: impl Fn(&T) -> Uuid) -> Json<Value> {
    let more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let cursor = more.then(|| items.last().map(key)).flatten();
    Json(json!({"items": items, "page": {"nextCursor": cursor}}))
}

async fn menu(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<Uuid>,
    args: Result<Query<PageParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let branch = path(route)?;
    access(&app, &headers, branch, false).await?;
    let args = query(args)?;
    let limit = limit(args.limit)?;
    let items = sqlx::query_as::<_, Menu>(&format!(
        "{MENU_SQL} AND ($2::uuid IS NULL OR m.id>$2) ORDER BY m.id LIMIT $3"
    ))
    .bind(branch)
    .bind(args.cursor)
    .bind(limit + 1)
    .fetch_all(&app.db)
    .await?;
    Ok(page(items, limit, |item| item.id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoricalMenuParams {
    received_at: DateTime<Utc>,
    limit: Option<i64>,
    cursor: Option<Uuid>,
}

async fn backfill_menu(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<Uuid>,
    args: Result<Query<HistoricalMenuParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let branch = path(route)?;
    access(&app, &headers, branch, true).await?;
    let args = query(args)?;
    if args.received_at > Utc::now() {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Giờ thực thu không được nằm trong tương lai",
        ));
    }
    writes::business_date(args.received_at)?;
    let limit = limit(args.limit)?;
    let items = sqlx::query_as::<_, Menu>(&format!(
        "{} AND ($3::uuid IS NULL OR m.id>$3) ORDER BY m.id LIMIT $4",
        model::HISTORICAL_MENU_SQL
    ))
    .bind(branch)
    .bind(args.received_at)
    .bind(args.cursor)
    .bind(limit + 1)
    .fetch_all(&app.db)
    .await?;
    Ok(page(items, limit, |item| item.id))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Filters {
    limit: Option<i64>,
    cursor: Option<Uuid>,
    bill_no: Option<String>,
    table_id: Option<Uuid>,
    status: Option<String>,
    from: Option<NaiveDate>,
    to: Option<NaiveDate>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<Uuid>,
    args: Result<Query<Filters>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let branch = path(route)?;
    let session = access(&app, &headers, branch, false).await?;
    let args = query(args)?;
    let limit = limit(args.limit)?;
    if args
        .status
        .as_deref()
        .is_some_and(|status| !matches!(status, "open" | "paid" | "cancelled"))
        || matches!((args.from, args.to), (Some(from), Some(to)) if from > to)
    {
        return Err(ApiError::invalid());
    }
    let bill_no = args
        .bill_no
        .as_deref()
        .map(str::parse::<i64>)
        .transpose()
        .map_err(|_| ApiError::invalid())?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, BillRow>(&format!(
        "SELECT {BILL_COLUMNS} FROM bills WHERE branch_id=$1
        AND ($2::uuid IS NULL OR id>$2) AND ($3::bigint IS NULL OR bill_no=$3)
        AND ($4::uuid IS NULL OR table_id=$4) AND ($5::text IS NULL OR status=$5)
        AND ($6::date IS NULL OR business_date >= $6) AND ($7::date IS NULL OR business_date <= $7)
        AND (NOT $8 OR status='open') ORDER BY id LIMIT $9"
    ))
    .bind(branch)
    .bind(args.cursor)
    .bind(bill_no)
    .bind(args.table_id)
    .bind(args.status)
    .bind(args.from)
    .bind(args.to)
    .bind(session.role == Role::Staff)
    .bind(limit + 1)
    .fetch_all(&mut *tx)
    .await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in rows {
        items.push(model::with_items(&mut tx, row).await?);
    }
    tx.commit().await?;
    Ok(page(items, limit, |bill| bill.row.id))
}

async fn read_bill(
    app: &App,
    headers: &HeaderMap,
    branch: Uuid,
    id: Uuid,
) -> Result<Bill, ApiError> {
    let session = access(app, headers, branch, false).await?;
    let mut tx = app.db.begin().await?;
    let bill = model::bill(&mut tx, branch, id, "FOR SHARE").await?;
    if session.role == Role::Staff && bill.row.status != "open" {
        return Err(not_found());
    }
    tx.commit().await?;
    Ok(bill)
}

async fn detail(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
) -> Result<Json<Bill>, ApiError> {
    let (branch, id) = path(route)?;
    Ok(Json(read_bill(&app, &headers, branch, id).await?))
}

async fn preview(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
) -> Result<Json<Value>, ApiError> {
    let (branch, id) = path(route)?;
    let bill = read_bill(&app, &headers, branch, id).await?;
    Ok(Json(
        json!({"billId": id, "billNo": bill.row.bill_no.to_string(), "version": bill.row.version,
        "branchId": branch, "tableId": bill.row.table_id, "items": bill.items,
        "totalVnd": bill.row.effective_total_vnd.to_string(), "label": "Tạm tính"}),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PrintQuery {
    version: i64,
}

async fn preview_pdf(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    args: Result<Query<PrintQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let (branch, id) = path(route)?;
    let bill = read_bill(&app, &headers, branch, id).await?;
    if bill.row.version != query(args)?.version {
        return Err(conflict(
            "BILL_VERSION_CONFLICT",
            "Bill đã thay đổi, vui lòng tải lại",
        ));
    }
    let bytes = tokio::task::spawn_blocking(move || pdf::render(&bill))
        .await
        .map_err(|_| pdf::failure())??;
    Ok((
        [
            (header::CONTENT_TYPE, "application/pdf"),
            (
                header::CONTENT_DISPOSITION,
                "inline; filename=\"bill-tam-tinh.pdf\"",
            ),
        ],
        bytes,
    )
        .into_response())
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Revision {
    #[serde(skip)]
    id: Uuid,
    version: i64,
    action: String,
    before: Option<Value>,
    after: Value,
    #[serde(serialize_with = "model::money")]
    difference_vnd: i64,
    reason: Option<String>,
    acted_by: Uuid,
    acted_at: DateTime<Utc>,
}

async fn history(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    args: Result<Query<PageParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let (branch, id) = path(route)?;
    access(&app, &headers, branch, true).await?;
    let args = query(args)?;
    let limit = limit(args.limit)?;
    let mut db = app.db.acquire().await?;
    model::row(&mut db, branch, id, "").await?;
    let items = sqlx::query_as::<_, Revision>("SELECT id,version,action,before_snapshot AS before,after_snapshot AS after,difference_vnd,reason,acted_by,acted_at
        FROM bill_history WHERE branch_id=$1 AND bill_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4")
        .bind(branch).bind(id).bind(args.cursor).bind(limit + 1).fetch_all(&mut *db).await?;
    Ok(page(items, limit, |row| row.id))
}
