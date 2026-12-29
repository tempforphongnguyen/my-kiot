use crate::{
    ApiError, ApiJson, App,
    accounts::{Session, authenticate, require_full},
    commands::{Start, reply},
    operations::{Page, PageQuery, Role, page, require_branch},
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
type Params = Result<Query<PageQuery>, QueryRejection>;
const CREATED: StatusCode = StatusCode::CREATED;
const OK: StatusCode = StatusCode::OK;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route(
            "/branches/{branch}/catalog/menu",
            get(menu).post(create_item),
        )
        .route("/branches/{branch}/catalog/menu/{item}", post(change_item))
        .route(
            "/branches/{branch}/catalog/offers/{item}",
            post(change_offer),
        )
        .route(
            "/branches/{branch}/catalog/tables",
            get(tables).post(create_table),
        )
        .route(
            "/branches/{branch}/catalog/tables/{table}",
            post(change_table),
        )
}

async fn access(
    app: &App,
    headers: &HeaderMap,
    branch: Uuid,
    owner: bool,
) -> Result<Session, ApiError> {
    let session = authenticate(app, headers).await?;
    require_full(&session)?;
    if !session.role.can_manage() || (owner && session.role != Role::Owner) {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "ACTION_FORBIDDEN",
            "Không có quyền cấu hình",
        ));
    }
    require_branch(&app.db, &session, branch).await?;
    Ok(session)
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy món hoặc bàn trong phạm vi",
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

pub(crate) fn code(value: &str) -> Result<&str, ApiError> {
    let value = value.trim();
    if (1..=32).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        Ok(value)
    } else {
        Err(invalid(
            "Mã cần từ 1 đến 32 ký tự, dùng chữ không dấu, số, dấu gạch ngang hoặc gạch dưới",
        ))
    }
}

pub(crate) fn name(value: &str) -> Result<&str, ApiError> {
    let value = value.trim();
    if !(1..=120).contains(&value.chars().count()) || value.chars().any(char::is_control) {
        return Err(invalid("Tên cần từ 1 đến 120 ký tự hợp lệ"));
    }
    Ok(value)
}

pub(crate) fn price(value: &str) -> Result<i64, ApiError> {
    if !(1..=19).contains(&value.len())
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(invalid("Giá VND phải là số nguyên không âm"));
    }
    value
        .parse()
        .map_err(|_| invalid("Giá VND vượt giới hạn cho phép"))
}

macro_rules! begin {
    ($app:expr,$headers:expr,$branch:expr,$session:expr,$operation:expr,$body:expr,$status:expr) => {
        match Start::authorized($app, $headers, $branch, $session, $operation, $body).await? {
            Start::Action(command) => command,
            Start::Cached(value) => return Ok(reply($status, value)),
        }
    };
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct MenuItem {
    id: Uuid,
    code: String,
    name: String,
    active: bool,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    id: Uuid,
    active: bool,
    price_vnd: String,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct CatalogMenu {
    #[sqlx(flatten)]
    #[serde(flatten)]
    item: MenuItem,
    price_vnd: Option<String>,
    selling: bool,
}

async fn menu(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    query: Params,
) -> Result<Json<Page<CatalogMenu>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, branch, false).await?;
    let Query(query) = query.map_err(|_| ApiError::invalid())?;
    let limit = query.limit()?;
    let items = sqlx::query_as(
        "SELECT m.id,m.code,m.name,m.active,b.price_vnd::text AS price_vnd,
        coalesce(b.active,false) AS selling FROM menu_items m
        LEFT JOIN branch_menu_items b ON b.menu_item_id=m.id AND b.branch_id=$1
        WHERE ($2::uuid IS NULL OR m.id>$2) ORDER BY m.id LIMIT $3",
    )
    .bind(branch)
    .bind(query.cursor)
    .bind(limit as i64 + 1)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(page(items, limit, |row: &CatalogMenu| row.item.id)))
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct NewEntry {
    code: String,
    name: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeEntry {
    name: String,
    active: bool,
}

async fn menu_version(db: &mut sqlx::PgConnection, id: Uuid) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO menu_item_versions(menu_item_id,effective_at,name,active)
        SELECT id,greatest(clock_timestamp(),(SELECT max(effective_at)+interval '1 microsecond'
          FROM menu_item_versions WHERE menu_item_id=$1)),name,active FROM menu_items WHERE id=$1",
    )
    .bind(id)
    .execute(db)
    .await?;
    Ok(())
}

async fn create_item(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    ApiJson(body): ApiJson<NewEntry>,
) -> Result<Response, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch, true).await?;
    let mut command = begin!(
        &app,
        &headers,
        branch,
        session,
        "catalog_menu_created",
        &body,
        CREATED
    );
    let id = Uuid::new_v4();
    let item: MenuItem = sqlx::query_as(
        "INSERT INTO menu_items(id,code,name) VALUES($1,$2,$3)
        ON CONFLICT(code) DO NOTHING RETURNING id,code,name,active",
    )
    .bind(id)
    .bind(code(&body.code)?.to_ascii_uppercase())
    .bind(name(&body.name)?)
    .fetch_optional(&mut *command.tx)
    .await?
    .ok_or_else(|| conflict("MENU_CODE_EXISTS", "Mã món đã tồn tại"))?;
    menu_version(&mut command.tx, id).await?;
    let result = json!(item);
    command
        .finish_with_details(
            "menu_item",
            id,
            CREATED,
            result.clone(),
            json!({"before":null,"after":result,"scope":"chain"}),
        )
        .await
}

async fn change_item(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<ChangeEntry>,
) -> Result<Response, ApiError> {
    let Path((branch, id)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch, true).await?;
    let mut command = begin!(
        &app,
        &headers,
        branch,
        session,
        "catalog_menu_changed",
        (id, &body),
        OK
    );
    let before: MenuItem =
        sqlx::query_as("SELECT id,code,name,active FROM menu_items WHERE id=$1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *command.tx)
            .await?
            .ok_or_else(not_found)?;
    let item: MenuItem = sqlx::query_as(
        "UPDATE menu_items SET name=$2,active=$3 WHERE id=$1 RETURNING id,code,name,active",
    )
    .bind(id)
    .bind(name(&body.name)?)
    .bind(body.active)
    .fetch_one(&mut *command.tx)
    .await?;
    if (item.name.as_str(), item.active) != (before.name.as_str(), before.active) {
        menu_version(&mut command.tx, id).await?;
    }
    let result = json!(item);
    command
        .finish_with_details(
            "menu_item",
            id,
            OK,
            result.clone(),
            json!({"before":before,"after":result,"scope":"chain"}),
        )
        .await
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChangeOffer {
    price_vnd: String,
    active: bool,
}

async fn change_offer(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<ChangeOffer>,
) -> Result<Response, ApiError> {
    let Path((branch, item)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch, false).await?;
    let mut command = begin!(
        &app,
        &headers,
        branch,
        session,
        "catalog_offer_changed",
        (item, &body),
        OK
    );
    let amount = price(&body.price_vnd)?;
    // All catalog writes for the same item acquire the shared-menu row first.
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM menu_items WHERE id=$1 FOR UPDATE")
        .bind(item)
        .fetch_optional(&mut *command.tx)
        .await?
        .ok_or_else(not_found)?;
    let before: Option<Offer> = sqlx::query_as(
        "SELECT id,active,price_vnd::text AS price_vnd FROM branch_menu_items
        WHERE branch_id=$1 AND menu_item_id=$2",
    )
    .bind(branch)
    .bind(item)
    .fetch_optional(&mut *command.tx)
    .await?;
    let offer: Offer = sqlx::query_as("INSERT INTO branch_menu_items(id,branch_id,menu_item_id,price_vnd,active) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(branch_id,menu_item_id) DO UPDATE SET price_vnd=excluded.price_vnd,active=excluded.active
        RETURNING id,active,price_vnd::text AS price_vnd")
        .bind(Uuid::new_v4()).bind(branch).bind(item).bind(amount).bind(body.active)
        .fetch_one(&mut *command.tx).await?;
    if before
        .as_ref()
        .is_none_or(|old| old.price_vnd != offer.price_vnd || old.active != offer.active)
    {
        sqlx::query("INSERT INTO branch_menu_versions(branch_id,branch_menu_item_id,effective_at,price_vnd,active)
            VALUES($1,$2,greatest(clock_timestamp(),(SELECT max(effective_at)+interval '1 microsecond'
              FROM branch_menu_versions WHERE branch_id=$1 AND branch_menu_item_id=$2)),$3,$4)")
            .bind(branch).bind(offer.id).bind(amount).bind(offer.active).execute(&mut *command.tx).await?;
    }
    let id = offer.id;
    let result = json!(offer);
    command
        .finish_with_details(
            "branch_menu_item",
            id,
            OK,
            result.clone(),
            json!({"before":before,"after":result,"menuItemId":item}),
        )
        .await
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct CatalogTable {
    id: Uuid,
    code: String,
    name: String,
    active: bool,
    open_bills: i64,
}

const TABLE: &str = "SELECT t.id,t.code,t.display_name AS name,t.active,
    (SELECT count(*) FROM bills b WHERE b.branch_id=t.branch_id AND b.table_id=t.id AND b.status='open') AS open_bills
    FROM dining_tables t WHERE t.branch_id=$1";

async fn tables(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    query: Params,
) -> Result<Json<Page<CatalogTable>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, branch, false).await?;
    let Query(query) = query.map_err(|_| ApiError::invalid())?;
    let limit = query.limit()?;
    let rows = sqlx::query_as(&format!(
        "{TABLE} AND ($2::uuid IS NULL OR t.id>$2) ORDER BY t.id LIMIT $3"
    ))
    .bind(branch)
    .bind(query.cursor)
    .bind(limit as i64 + 1)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(page(rows, limit, |row: &CatalogTable| row.id)))
}

async fn create_table(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    ApiJson(body): ApiJson<NewEntry>,
) -> Result<Response, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch, false).await?;
    let mut command = begin!(
        &app,
        &headers,
        branch,
        session,
        "catalog_table_created",
        &body,
        CREATED
    );
    let id = Uuid::new_v4();
    let table: CatalogTable = sqlx::query_as("INSERT INTO dining_tables(id,branch_id,code,display_name) VALUES($1,$2,$3,$4)
        ON CONFLICT(branch_id,code) DO NOTHING RETURNING id,code,display_name AS name,active,0::bigint AS open_bills")
        .bind(id).bind(branch).bind(code(&body.code)?.to_ascii_uppercase()).bind(name(&body.name)?)
        .fetch_optional(&mut *command.tx).await?
        .ok_or_else(|| conflict("TABLE_CODE_EXISTS","Mã bàn đã tồn tại tại chi nhánh"))?;
    let result = json!(table);
    command
        .finish_with_details(
            "dining_table",
            id,
            CREATED,
            result.clone(),
            json!({"before":null,"after":result}),
        )
        .await
}

async fn change_table(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<ChangeEntry>,
) -> Result<Response, ApiError> {
    let Path((branch, id)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch, false).await?;
    let mut command = begin!(
        &app,
        &headers,
        branch,
        session,
        "catalog_table_changed",
        (id, &body),
        OK
    );
    // Open/split/close also lock the table. Read open bills in a fresh statement after acquiring it.
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM dining_tables WHERE branch_id=$1 AND id=$2 FOR UPDATE",
    )
    .bind(branch)
    .bind(id)
    .fetch_optional(&mut *command.tx)
    .await?
    .ok_or_else(not_found)?;
    let before: CatalogTable = sqlx::query_as(&format!("{TABLE} AND t.id=$2"))
        .bind(branch)
        .bind(id)
        .fetch_one(&mut *command.tx)
        .await?;
    if !body.active && before.open_bills > 0 {
        return Err(conflict(
            "TABLE_HAS_OPEN_BILLS",
            "Bàn còn bill mở. Hãy xử lý hết bill trước khi ngừng sử dụng",
        ));
    }
    let label = name(&body.name)?;
    sqlx::query("UPDATE dining_tables SET display_name=$3,active=$4 WHERE branch_id=$1 AND id=$2")
        .bind(branch)
        .bind(id)
        .bind(label)
        .bind(body.active)
        .execute(&mut *command.tx)
        .await?;
    let result = json!(CatalogTable {
        id,
        code: before.code.clone(),
        name: label.to_owned(),
        active: body.active,
        open_bills: before.open_bills
    });
    command
        .finish_with_details(
            "dining_table",
            id,
            OK,
            result.clone(),
            json!({"before":before,"after":result}),
        )
        .await
}
