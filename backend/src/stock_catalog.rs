use crate::{
    ApiError, ApiJson, App,
    catalog::{code, name},
    commands::{Start, reply},
    inventory::access,
    operations::{Page, PageQuery, Role, page},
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
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

type Id<T> = Result<Path<T>, PathRejection>;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route(
            "/branches/{branch}/inventory/catalog",
            get(list).post(create),
        )
        .route("/branches/{branch}/inventory/catalog/{item}", post(rename))
        .route(
            "/branches/{branch}/inventory/catalog/{item}/tracking",
            post(track),
        )
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: Uuid,
    code: String,
    name: String,
    unit: String,
    allows_fraction: bool,
    tracked: bool,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    args: Result<Query<PageQuery>, QueryRejection>,
) -> Result<Json<Page<Item>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, Some(branch), true).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let limit = args.limit()?;
    let items = sqlx::query_as("SELECT i.id,i.code,i.name,i.unit,i.allows_fraction,(b.inventory_item_id IS NOT NULL) AS tracked
        FROM inventory_items i LEFT JOIN stock_balances b ON b.inventory_item_id=i.id AND b.branch_id=$1
        WHERE i.active AND ($2::uuid IS NULL OR i.id>$2) ORDER BY i.id LIMIT $3")
        .bind(branch).bind(args.cursor).bind(limit as i64+1).fetch_all(&app.db).await?;
    Ok(Json(page(items, limit, |item: &Item| item.id)))
}

fn owner_only(role: Role) -> Result<(), ApiError> {
    if role == Role::Owner {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::FORBIDDEN,
        "ACTION_FORBIDDEN",
        "Chỉ Chủ quán được quản trị danh mục kho chung",
    ))
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy mặt hàng kho",
    )
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewItem {
    code: String,
    name: String,
    unit: String,
    allows_fraction: bool,
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    ApiJson(body): ApiJson<NewItem>,
) -> Result<Response, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, Some(branch), true).await?;
    owner_only(session.role)?;
    let status = StatusCode::CREATED;
    let mut command =
        match Start::authorized(&app, &headers, branch, session, "stock_item_created", &body)
            .await?
        {
            Start::Action(c) => c,
            Start::Cached(value) => return Ok(reply(status, value)),
        };
    let unit = name(&body.unit)?;
    if unit.chars().count() > 24
        || (body.allows_fraction && matches!(unit.to_lowercase().as_str(), "chai" | "lon"))
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_STOCK_UNIT",
            "Đơn vị tối đa 24 ký tự. Chai và lon chỉ dùng số nguyên",
        ));
    }
    let id = Uuid::new_v4();
    let item: Item = sqlx::query_as(
        "INSERT INTO inventory_items(id,code,name,unit,allows_fraction) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(code) DO NOTHING RETURNING id,code,name,unit,allows_fraction,false AS tracked",
    )
    .bind(id)
    .bind(code(&body.code)?.to_ascii_uppercase())
    .bind(name(&body.name)?)
    .bind(unit)
    .bind(body.allows_fraction)
    .fetch_optional(&mut *command.tx)
    .await?
    .ok_or_else(|| {
        ApiError::new(
            StatusCode::CONFLICT,
            "STOCK_CODE_EXISTS",
            "Mã mặt hàng kho đã tồn tại",
        )
    })?;
    let result = json!(item);
    command
        .finish_with_details(
            "inventory_item",
            id,
            status,
            result.clone(),
            json!({"before":null,"after":result,"scope":"chain"}),
        )
        .await
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    name: String,
}

async fn rename(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Rename>,
) -> Result<Response, ApiError> {
    let Path((branch, id)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, Some(branch), true).await?;
    owner_only(session.role)?;
    let status = StatusCode::OK;
    let mut command = match Start::authorized(
        &app,
        &headers,
        branch,
        session,
        "stock_item_renamed",
        (id, &body),
    )
    .await?
    {
        Start::Action(c) => c,
        Start::Cached(value) => return Ok(reply(status, value)),
    };
    let before: String =
        sqlx::query_scalar("SELECT name FROM inventory_items WHERE id=$1 AND active FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *command.tx)
            .await?
            .ok_or_else(not_found)?;
    let label = name(&body.name)?;
    sqlx::query("UPDATE inventory_items SET name=$2 WHERE id=$1")
        .bind(id)
        .bind(label)
        .execute(&mut *command.tx)
        .await?;
    let result = json!({"id":id,"name":label});
    command
        .finish_with_details(
            "inventory_item",
            id,
            status,
            result,
            json!({"before":{"name":before},"after":{"name":label},"scope":"chain"}),
        )
        .await
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Track {}

async fn track(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Track>,
) -> Result<Response, ApiError> {
    let Path((branch, id)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, Some(branch), true).await?;
    let status = StatusCode::OK;
    let mut command = match Start::authorized(
        &app,
        &headers,
        branch,
        session,
        "stock_tracking_enabled",
        (id, &body),
    )
    .await?
    {
        Start::Action(c) => c,
        Start::Cached(value) => return Ok(reply(status, value)),
    };
    let added = sqlx::query(
        "INSERT INTO stock_balances(branch_id,inventory_item_id,on_hand)
        SELECT $1,id,0 FROM inventory_items WHERE id=$2 AND active ON CONFLICT DO NOTHING",
    )
    .bind(branch)
    .bind(id)
    .execute(&mut *command.tx)
    .await?;
    if added.rows_affected() == 0 {
        let tracking = sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM stock_balances WHERE branch_id=$1 AND inventory_item_id=$2)")
            .bind(branch).bind(id).fetch_one(&mut *command.tx).await?;
        if !tracking {
            return Err(not_found());
        }
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "STOCK_ALREADY_TRACKED",
            "Chi nhánh đã theo dõi mặt hàng này",
        ));
    }
    let result = json!({"id":id,"tracked":true});
    command
        .finish_with_details(
            "inventory_item",
            id,
            status,
            result,
            json!({"before":{"tracked":false},"after":{"tracked":true,"onHand":"0"}}),
        )
        .await
}
