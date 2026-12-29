use crate::{
    ApiError, App,
    accounts::{Session, authenticate, require_full},
};
use axum::{
    Json,
    extract::{
        Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub(crate) enum Role {
    Staff,
    Cashier,
    Manager,
    Owner,
}

impl Role {
    pub(crate) fn can_collect(self) -> bool {
        !matches!(self, Self::Staff)
    }

    pub(crate) fn can_manage(self) -> bool {
        matches!(self, Self::Manager | Self::Owner)
    }

    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Staff => "staff",
            Self::Cashier => "cashier",
            Self::Manager => "manager",
            Self::Owner => "owner",
        }
    }
}

#[derive(FromRow, Serialize)]
pub(crate) struct Branch {
    pub(crate) id: Uuid,
    code: String,
    name: String,
}

const SCOPE: &str = "b.active AND CASE $2::text
    WHEN 'owner' THEN true
    WHEN 'manager' THEN EXISTS (SELECT 1 FROM user_branch_access access WHERE access.branch_id=b.id AND access.user_id=$1)
    ELSE EXISTS (SELECT 1 FROM shifts s JOIN shift_assignments a ON a.shift_id=s.id AND a.branch_id=s.branch_id
                 JOIN user_branch_access grant_scope ON grant_scope.branch_id=a.branch_id AND grant_scope.user_id=a.user_id
                 WHERE s.branch_id=b.id AND a.user_id=$1 AND s.starts_at <= now() AND s.ends_at > now()) END";

pub(crate) async fn accessible_branches(
    db: &PgPool,
    session: &Session,
) -> Result<Vec<Branch>, ApiError> {
    Ok(sqlx::query_as::<_, Branch>(&format!(
        "SELECT b.id,b.code,b.name FROM branches b WHERE {SCOPE} ORDER BY b.id"
    ))
    .bind(session.user_id)
    .bind(session.role.code())
    .fetch_all(db)
    .await?)
}

pub(crate) async fn require_branch(
    db: &PgPool,
    session: &Session,
    branch: Uuid,
) -> Result<(), ApiError> {
    let visible = sqlx::query_scalar::<_, bool>(&format!(
        "SELECT EXISTS(SELECT 1 FROM branches b WHERE b.id=$3 AND {SCOPE})"
    ))
    .bind(session.user_id)
    .bind(session.role.code())
    .bind(branch)
    .fetch_one(db)
    .await?;
    if visible {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy tài nguyên",
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PageQuery {
    limit: Option<usize>,
    pub(crate) cursor: Option<Uuid>,
}

impl PageQuery {
    pub(crate) fn limit(&self) -> Result<usize, ApiError> {
        let limit = self.limit.unwrap_or(30);
        if (1..=100).contains(&limit) {
            Ok(limit)
        } else {
            Err(ApiError::invalid())
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PageInfo {
    next_cursor: Option<Uuid>,
}

#[derive(Serialize)]
pub(crate) struct Page<T> {
    items: Vec<T>,
    page: PageInfo,
}

pub(crate) fn page<T>(mut items: Vec<T>, limit: usize, id: impl Fn(&T) -> Uuid) -> Page<T> {
    let more = items.len() > limit;
    items.truncate(limit);
    let next_cursor = if more { items.last().map(id) } else { None };
    Page {
        items,
        page: PageInfo { next_cursor },
    }
}

pub(crate) async fn list_branches(
    State(app): State<App>,
    headers: HeaderMap,
    query: Result<Query<PageQuery>, QueryRejection>,
) -> Result<Json<Page<Branch>>, ApiError> {
    let session = authenticate(&app, &headers).await?;
    require_full(&session)?;
    let Query(query) = query.map_err(|_| ApiError::invalid())?;
    let limit = query.limit()?;
    let branches = accessible_branches(&app.db, &session)
        .await?
        .into_iter()
        .filter(|branch| query.cursor.is_none_or(|cursor| branch.id > cursor))
        .take(limit + 1)
        .collect();
    Ok(Json(page(branches, limit, |branch| branch.id)))
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Table {
    id: Uuid,
    code: String,
    name: String,
    open_bill_ids: Vec<Uuid>,
}

pub(crate) async fn list_tables(
    State(app): State<App>,
    headers: HeaderMap,
    path: Result<Path<Uuid>, PathRejection>,
    query: Result<Query<PageQuery>, QueryRejection>,
) -> Result<Json<Page<Table>>, ApiError> {
    let session = authenticate(&app, &headers).await?;
    require_full(&session)?;
    let Path(branch) = path.map_err(|_| ApiError::invalid())?;
    let Query(query) = query.map_err(|_| ApiError::invalid())?;
    let limit = query.limit()?;
    // Check scope and read tables in the same SQL statement, including branches with no tables.
    let rows =
        sqlx::query_as::<_, (Option<Uuid>, Option<String>, Option<String>, Vec<Uuid>)>(&format!(
            "SELECT t.id,t.code,t.display_name, ARRAY(SELECT id FROM bills
            WHERE branch_id=b.id AND table_id=t.id AND status='open' ORDER BY bill_no)
         FROM branches b LEFT JOIN LATERAL (
            SELECT id,code,display_name FROM dining_tables WHERE branch_id=b.id AND active
            AND ($4::uuid IS NULL OR id > $4) ORDER BY id LIMIT $5
         ) t ON true WHERE b.id=$3 AND {SCOPE} ORDER BY t.id"
        ))
        .bind(session.user_id)
        .bind(session.role.code())
        .bind(branch)
        .bind(query.cursor)
        .bind((limit + 1) as i64)
        .fetch_all(&app.db)
        .await?;
    if rows.is_empty() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "RESOURCE_NOT_FOUND",
            "Không tìm thấy tài nguyên",
        ));
    }
    let tables = rows
        .into_iter()
        .filter_map(|(id, code, name, open_bill_ids)| {
            Some(Table {
                id: id?,
                code: code?,
                name: name?,
                open_bill_ids,
            })
        })
        .collect();
    Ok(Json(page(tables, limit, |table| table.id)))
}
