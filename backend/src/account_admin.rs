use crate::{
    ApiError, ApiJson, App,
    accounts::{Session, authenticate, csrf, password_hash, random_token, require_full},
    operations::Role,
};
use axum::{
    Json, Router,
    extract::{
        Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use std::collections::HashSet;
use uuid::Uuid;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/accounts", get(list).post(create))
        .route("/accounts/{id}", patch(update))
        .route("/accounts/{id}/password-reset", post(reset))
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    id: Uuid,
    login_name: String,
    display_name: String,
    role: Role,
    branch_ids: Vec<Uuid>,
    active: bool,
    must_change_password: bool,
}

const ACCOUNT_SQL: &str = "SELECT u.id,u.login_name,u.display_name,u.role_code AS role,u.active,u.must_change_password,
    ARRAY(SELECT a.branch_id FROM user_branch_access a WHERE a.user_id=u.id ORDER BY a.branch_id) AS branch_ids FROM users u";

fn forbidden() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "ACTION_FORBIDDEN",
        "Không có quyền quản trị tài khoản này",
    )
}
fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy tài khoản",
    )
}
fn conflict(code: &'static str, title: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code, title)
}

async fn admin(app: &App, headers: &HeaderMap) -> Result<Session, ApiError> {
    let session = authenticate(app, headers).await?;
    require_full(&session)?;
    if session.role.can_manage() {
        Ok(session)
    } else {
        Err(forbidden())
    }
}

async fn account(db: &mut PgConnection, id: Uuid) -> Result<Account, ApiError> {
    sqlx::query_as::<_, Account>(&format!("{ACCOUNT_SQL} WHERE u.id=$1"))
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(not_found)
}

fn can_manage(actor: &Account, target_role: Role, target_branches: &[Uuid]) -> bool {
    actor.active
        && match actor.role {
            Role::Owner => true,
            Role::Manager => {
                matches!(target_role, Role::Staff | Role::Cashier)
                    && !target_branches.is_empty()
                    && target_branches
                        .iter()
                        .all(|branch| actor.branch_ids.contains(branch))
            }
            _ => false,
        }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PageParams {
    limit: Option<i64>,
    cursor: Option<Uuid>,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    args: Result<Query<PageParams>, QueryRejection>,
) -> Result<Json<Value>, ApiError> {
    let session = admin(&app, &headers).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let limit = args.limit.unwrap_or(30);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::invalid());
    }
    let mut db = app.db.acquire().await?;
    let actor = account(&mut db, session.user_id).await?;
    if !actor.active || !actor.role.can_manage() {
        return Err(forbidden());
    }
    let mut items = sqlx::query_as::<_, Account>(&format!("{ACCOUNT_SQL} WHERE ($1::uuid IS NULL OR u.id>$1)
        AND ($2 OR (u.role_code IN ('staff','cashier')
            AND EXISTS(SELECT 1 FROM user_branch_access a WHERE a.user_id=u.id)
            AND NOT EXISTS(SELECT 1 FROM user_branch_access a WHERE a.user_id=u.id AND NOT (a.branch_id=ANY($3::uuid[])))))
        ORDER BY u.id LIMIT $4"))
        .bind(args.cursor).bind(actor.role==Role::Owner).bind(actor.branch_ids).bind(limit+1).fetch_all(&mut *db).await?;
    let more = items.len() > limit as usize;
    items.truncate(limit as usize);
    let cursor = if more {
        items.last().map(|entry| entry.id)
    } else {
        None
    };
    Ok(Json(json!({"items":items,"page":{"nextCursor":cursor}})))
}

async fn validate_scope(
    db: &mut PgConnection,
    role: Role,
    branches: &[Uuid],
) -> Result<(), ApiError> {
    if (role == Role::Owner && !branches.is_empty())
        || (role != Role::Owner && branches.is_empty())
        || branches.len() > 100
        || branches.iter().collect::<HashSet<_>>().len() != branches.len()
    {
        return Err(ApiError::invalid());
    }
    let valid: i64 =
        sqlx::query_scalar("SELECT count(*) FROM branches WHERE active AND id=ANY($1::uuid[])")
            .bind(branches)
            .fetch_one(db)
            .await?;
    if valid as usize != branches.len() {
        return Err(ApiError::invalid());
    }
    Ok(())
}

async fn set_scope(db: &mut PgConnection, id: Uuid, branches: &[Uuid]) -> Result<(), ApiError> {
    sqlx::query("DELETE FROM user_branch_access WHERE user_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    sqlx::query("INSERT INTO user_branch_access(user_id,branch_id) SELECT $1,branch_id FROM unnest($2::uuid[]) AS source(branch_id)")
        .bind(id).bind(branches).execute(db).await?;
    Ok(())
}

async fn temporary_password() -> Result<(String, String), ApiError> {
    tokio::task::spawn_blocking(|| {
        let password = random_token();
        password_hash(&password).map(|hash| (password, hash))
    })
    .await
    .ok()
    .and_then(Result::ok)
    .ok_or_else(|| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "Không thể tạo mật khẩu tạm",
        )
    })
}

async fn serialize_management(db: &mut PgConnection) -> Result<(), ApiError> {
    // Serialize authorization-changing actions and the last-owner invariant, without blocking read-only traffic.
    sqlx::query("SELECT pg_advisory_xact_lock(747440102)")
        .execute(db)
        .await?;
    Ok(())
}

async fn audit(
    db: &mut PgConnection,
    actor: Uuid,
    target: Uuid,
    action: &str,
    details: Value,
) -> Result<(), ApiError> {
    sqlx::query("INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,recorded_at,details) VALUES($1,$2,$3,'user',$4,now(),$5)")
        .bind(Uuid::new_v4()).bind(actor).bind(action).bind(target).bind(details).execute(db).await?;
    Ok(())
}

async fn revoke(db: &mut PgConnection, target: Uuid) -> Result<(), ApiError> {
    sqlx::query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL")
        .bind(target)
        .execute(db)
        .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    login_name: String,
    display_name: String,
    role: Role,
    branch_ids: Vec<Uuid>,
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    ApiJson(body): ApiJson<Create>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let session = admin(&app, &headers).await?;
    csrf(&app, &headers, &session)?;
    let login = body.login_name.trim().to_ascii_lowercase();
    let name = body.display_name.trim();
    if !(1..=128).contains(&login.len())
        || !login.as_bytes()[0].is_ascii_alphanumeric()
        || !login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        || !(1..=128).contains(&name.chars().count())
    {
        return Err(ApiError::invalid());
    }
    let mut tx = app.db.begin().await?;
    serialize_management(&mut tx).await?;
    let actor = account(&mut tx, session.user_id).await?;
    if !can_manage(&actor, body.role, &body.branch_ids) {
        return Err(forbidden());
    }
    validate_scope(&mut tx, body.role, &body.branch_ids).await?;
    let (password, hash) = temporary_password().await?;
    let id = Uuid::new_v4();
    let row = sqlx::query("INSERT INTO users(id,login_name,display_name,password_hash,role_code,must_change_password) VALUES($1,$2,$3,$4,$5,true) ON CONFLICT(login_name) DO NOTHING")
        .bind(id).bind(login).bind(name).bind(hash).bind(body.role.code()).execute(&mut *tx).await?;
    if row.rows_affected() != 1 {
        return Err(conflict("ACCOUNT_LOGIN_EXISTS", "Tên đăng nhập đã tồn tại"));
    }
    set_scope(&mut tx, id, &body.branch_ids).await?;
    let model = account(&mut tx, id).await?;
    audit(
        &mut tx,
        actor.id,
        id,
        "account_created",
        json!({"role":model.role,"branchIds":model.branch_ids}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"account":model,"temporaryPassword":password})),
    ))
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Update {
    Lock,
    Unlock,
    ChangeAccess { role: Role, branch_ids: Vec<Uuid> },
}

async fn update(
    State(app): State<App>,
    headers: HeaderMap,
    route: Result<Path<Uuid>, PathRejection>,
    ApiJson(body): ApiJson<Update>,
) -> Result<Json<Account>, ApiError> {
    let Path(id) = route.map_err(|_| ApiError::invalid())?;
    let session = admin(&app, &headers).await?;
    csrf(&app, &headers, &session)?;
    let mut tx = app.db.begin().await?;
    serialize_management(&mut tx).await?;
    let actor = account(&mut tx, session.user_id).await?;
    let target = account(&mut tx, id).await?;
    if !can_manage(&actor, target.role, &target.branch_ids)
        || (actor.role != Role::Owner && !matches!(body, Update::Lock))
    {
        return Err(forbidden());
    }
    if target.active
        && target.role == Role::Owner
        && (matches!(body, Update::Lock)
            || matches!(body, Update::ChangeAccess {role, ..} if role != Role::Owner))
    {
        let owners: i64 =
            sqlx::query_scalar("SELECT count(*) FROM users WHERE active AND role_code='owner'")
                .fetch_one(&mut *tx)
                .await?;
        if owners <= 1 {
            return Err(conflict(
                "LAST_ACTIVE_OWNER",
                "Cần giữ ít nhất một chủ quán đang hoạt động",
            ));
        }
    }
    let action = match body {
        Update::Lock | Update::Unlock => {
            let active = matches!(body, Update::Unlock);
            sqlx::query("UPDATE users SET active=$1 WHERE id=$2")
                .bind(active)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            if active {
                "account_unlocked"
            } else {
                "account_locked"
            }
        }
        Update::ChangeAccess { role, branch_ids } => {
            validate_scope(&mut tx, role, &branch_ids).await?;
            sqlx::query("UPDATE users SET role_code=$1 WHERE id=$2")
                .bind(role.code())
                .bind(id)
                .execute(&mut *tx)
                .await?;
            set_scope(&mut tx, id, &branch_ids).await?;
            "account_access_changed"
        }
    };
    revoke(&mut tx, id).await?;
    let after = account(&mut tx, id).await?;
    audit(
        &mut tx,
        actor.id,
        id,
        action,
        json!({"before":target,"after":after}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(after))
}

async fn reset(
    State(app): State<App>,
    headers: HeaderMap,
    route: Result<Path<Uuid>, PathRejection>,
) -> Result<Json<Value>, ApiError> {
    let Path(id) = route.map_err(|_| ApiError::invalid())?;
    let session = admin(&app, &headers).await?;
    csrf(&app, &headers, &session)?;
    let mut tx = app.db.begin().await?;
    serialize_management(&mut tx).await?;
    let actor = account(&mut tx, session.user_id).await?;
    let target = account(&mut tx, id).await?;
    if !can_manage(&actor, target.role, &target.branch_ids) {
        return Err(forbidden());
    }
    let (password, hash) = temporary_password().await?;
    sqlx::query("UPDATE users SET password_hash=$1,must_change_password=true WHERE id=$2")
        .bind(hash)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM login_attempts WHERE login_name=$1")
        .bind(&target.login_name)
        .execute(&mut *tx)
        .await?;
    revoke(&mut tx, id).await?;
    audit(&mut tx, actor.id, id, "account_password_reset", json!({})).await?;
    let after = account(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(json!({"account":after,"temporaryPassword":password})))
}
