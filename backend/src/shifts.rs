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
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::FromRow;
use uuid::Uuid;

type Id<T> = Result<Path<T>, PathRejection>;
type Params = Result<Query<PageQuery>, QueryRejection>;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/branches/{branch}/shifts", get(list).post(create))
        .route("/branches/{branch}/shift-workers", get(workers))
        .route(
            "/branches/{branch}/shifts/{shift}/assignments",
            post(assign),
        )
}

async fn access(app: &App, headers: &HeaderMap, branch: Uuid) -> Result<Session, ApiError> {
    let session = authenticate(app, headers).await?;
    require_full(&session)?;
    if !session.role.can_manage() {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "ACTION_FORBIDDEN",
            "Không có quyền phân ca",
        ));
    }
    require_branch(&app.db, &session, branch).await?;
    Ok(session)
}

fn not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy ca hoặc tài khoản phù hợp trong chi nhánh",
    )
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Shift {
    id: Uuid,
    business_date: NaiveDate,
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ShiftView {
    #[serde(flatten)]
    shift: Shift,
    workers: Vec<Worker>,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct Worker {
    id: Uuid,
    login_name: String,
    display_name: String,
    role: Role,
}

async fn list(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    args: Params,
) -> Result<Json<Page<ShiftView>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, branch).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let limit = args.limit()?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows = sqlx::query_as::<_, Shift>(
        "SELECT id,business_date,starts_at,ends_at FROM shifts
        WHERE branch_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT $3",
    )
    .bind(branch)
    .bind(args.cursor)
    .bind(limit as i64 + 1)
    .fetch_all(&mut *tx)
    .await?;
    let mut items = Vec::with_capacity(rows.len());
    for shift in rows {
        let workers = sqlx::query_as::<_, Worker>(
            "SELECT u.id,u.login_name,u.display_name,u.role_code AS role
            FROM shift_assignments a JOIN users u ON u.id=a.user_id
            WHERE a.branch_id=$1 AND a.shift_id=$2 ORDER BY u.login_name",
        )
        .bind(branch)
        .bind(shift.id)
        .fetch_all(&mut *tx)
        .await?;
        items.push(ShiftView { shift, workers });
    }
    tx.commit().await?;
    Ok(Json(page(items, limit, |row| row.shift.id)))
}

async fn workers(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    args: Params,
) -> Result<Json<Page<Worker>>, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    access(&app, &headers, branch).await?;
    let Query(args) = args.map_err(|_| ApiError::invalid())?;
    let limit = args.limit()?;
    let rows = sqlx::query_as::<_, Worker>(
        "SELECT u.id,u.login_name,u.display_name,u.role_code AS role
        FROM users u JOIN user_branch_access a ON a.user_id=u.id
        WHERE a.branch_id=$1 AND u.active AND u.role_code IN ('staff','cashier')
        AND ($2::uuid IS NULL OR u.id>$2) ORDER BY u.id LIMIT $3",
    )
    .bind(branch)
    .bind(args.cursor)
    .bind(limit as i64 + 1)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(page(rows, limit, |row| row.id)))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Period {
    starts_at: DateTime<Utc>,
    ends_at: DateTime<Utc>,
}

async fn create(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<Uuid>,
    ApiJson(period): ApiJson<Period>,
) -> Result<Response, ApiError> {
    let Path(branch) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch).await?;
    let status = StatusCode::CREATED;
    let mut command =
        match Start::authorized(&app, &headers, branch, session, "shift_created", &period).await? {
            Start::Cached(body) => return Ok(reply(status, body)),
            Start::Action(command) => command,
        };
    if period.ends_at <= period.starts_at {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_SHIFT_PERIOD",
            "Giờ kết thúc phải sau giờ bắt đầu",
        ));
    }
    let id = Uuid::new_v4();
    let shift = sqlx::query_as::<_, Shift>("INSERT INTO shifts(id,branch_id,business_date,starts_at,ends_at)
        VALUES($1,$2,($3::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh' - interval '91 minutes')::date,$3,$4)
        RETURNING id,business_date,starts_at,ends_at")
        .bind(id).bind(branch).bind(period.starts_at).bind(period.ends_at).fetch_one(&mut *command.tx).await?;
    let body = json!(ShiftView {
        shift,
        workers: vec![]
    });
    command
        .finish_with_details("shift", id, status, body.clone(), body)
        .await
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Assignment {
    user_id: Uuid,
    assigned: bool,
}

async fn assign(
    State(app): State<App>,
    headers: HeaderMap,
    route: Id<(Uuid, Uuid)>,
    ApiJson(change): ApiJson<Assignment>,
) -> Result<Response, ApiError> {
    let Path((branch, shift)) = route.map_err(|_| ApiError::invalid())?;
    let session = access(&app, &headers, branch).await?;
    let status = StatusCode::OK;
    let operation = if change.assigned {
        "shift_worker_assigned"
    } else {
        "shift_worker_removed"
    };
    let mut command =
        match Start::authorized(&app, &headers, branch, session, operation, (shift, &change))
            .await?
        {
            Start::Cached(body) => return Ok(reply(status, body)),
            Start::Action(command) => command,
        };
    sqlx::query_scalar::<_, Uuid>("SELECT id FROM shifts WHERE branch_id=$1 AND id=$2 FOR UPDATE")
        .bind(branch)
        .bind(shift)
        .fetch_optional(&mut *command.tx)
        .await?
        .ok_or_else(not_found)?;
    let changed = if change.assigned {
        // Lock the target and its grant so that membership cannot disappear mid-assignment.
        sqlx::query_scalar::<_, Uuid>("SELECT u.id FROM users u JOIN user_branch_access a ON a.user_id=u.id
            WHERE a.branch_id=$1 AND u.id=$2 AND u.active AND u.role_code IN ('staff','cashier') FOR SHARE OF u,a")
            .bind(branch).bind(change.user_id).fetch_optional(&mut *command.tx).await?.ok_or_else(not_found)?;
        sqlx::query("INSERT INTO shift_assignments(branch_id,shift_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(branch).bind(shift).bind(change.user_id).execute(&mut *command.tx).await?
    } else {
        sqlx::query(
            "DELETE FROM shift_assignments WHERE branch_id=$1 AND shift_id=$2 AND user_id=$3",
        )
        .bind(branch)
        .bind(shift)
        .bind(change.user_id)
        .execute(&mut *command.tx)
        .await?
    };
    if changed.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "SHIFT_ASSIGNMENT_UNCHANGED",
            "Danh sách phân ca đã ở trạng thái yêu cầu. Hãy tải lại",
        ));
    }
    let body = json!({"shiftId":shift,"userId":change.user_id,"assigned":change.assigned});
    command
        .finish_with_details("shift", shift, status, body.clone(), body)
        .await
}
