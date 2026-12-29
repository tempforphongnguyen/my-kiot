use crate::{
    ApiError, App,
    accounts::{Session, csrf},
};
use axum::{
    Json,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

fn conflict(code: &'static str, title: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, code, title)
}
pub(crate) struct Write {
    pub(crate) tx: Transaction<'static, Postgres>,
    pub(crate) branch: Uuid,
    pub(crate) actor: Uuid,
    operation: &'static str,
    key: String,
}

pub(crate) enum Start {
    Action(Write),
    Cached(Value),
}

impl Start {
    pub(crate) async fn authorized(
        app: &App,
        headers: &HeaderMap,
        branch: Uuid,
        session: Session,
        operation: &'static str,
        request: impl Serialize,
    ) -> Result<Self, ApiError> {
        csrf(app, headers, &session)?;
        let key = headers
            .get("idempotency-key")
            .and_then(|value| value.to_str().ok())
            .filter(|value| {
                (16..=128).contains(&value.len()) && value.bytes().all(|b| b.is_ascii_graphic())
            })
            .ok_or_else(ApiError::invalid)?;
        let fingerprint = format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(&request).map_err(|_| ApiError::invalid())?)
        );
        let mut tx = app.db.begin().await?;
        let inserted = sqlx::query("INSERT INTO idempotency_records(branch_id,actor_id,operation,request_key,request_fingerprint)
            VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING")
            .bind(branch).bind(session.user_id).bind(operation).bind(key).bind(&fingerprint).execute(&mut *tx).await?;
        if inserted.rows_affected() == 0 {
            let (saved, result): (String, Option<Value>) = sqlx::query_as(
                "SELECT request_fingerprint,response_summary FROM idempotency_records
                WHERE branch_id=$1 AND actor_id=$2 AND operation=$3 AND request_key=$4",
            )
            .bind(branch)
            .bind(session.user_id)
            .bind(operation)
            .bind(key)
            .fetch_one(&mut *tx)
            .await?;
            if saved != fingerprint {
                return Err(conflict(
                    "IDEMPOTENCY_KEY_REUSED",
                    "Khóa yêu cầu đã được dùng với nội dung khác",
                ));
            }
            return Ok(Self::Cached(result.ok_or_else(|| {
                conflict("REQUEST_PENDING", "Yêu cầu chưa hoàn tất")
            })?));
        }
        Ok(Self::Action(Write {
            tx,
            branch,
            actor: session.user_id,
            operation,
            key: key.to_owned(),
        }))
    }
}

impl Write {
    pub(crate) async fn finish(
        self,
        entity_type: &'static str,
        id: Uuid,
        status: StatusCode,
        body: Value,
    ) -> Result<Response, ApiError> {
        self.finish_with_details(entity_type, id, status, body, serde_json::json!({}))
            .await
    }

    pub(crate) async fn finish_with_details(
        mut self,
        entity_type: &'static str,
        id: Uuid,
        status: StatusCode,
        body: Value,
        details: Value,
    ) -> Result<Response, ApiError> {
        sqlx::query("INSERT INTO audit_logs(id,branch_id,actor_id,action,entity_type,entity_id,recorded_at,details) VALUES($1,$2,$3,$4,$5,$6,now(),$7)")
            .bind(Uuid::new_v4()).bind(self.branch).bind(self.actor).bind(self.operation).bind(entity_type).bind(id).bind(details).execute(&mut *self.tx).await?;
        sqlx::query("UPDATE idempotency_records SET response_summary=$1 WHERE branch_id=$2 AND actor_id=$3 AND operation=$4 AND request_key=$5")
            .bind(&body).bind(self.branch).bind(self.actor).bind(self.operation).bind(self.key).execute(&mut *self.tx).await?;
        self.tx.commit().await?;
        Ok(reply(status, body))
    }
}

pub(crate) fn reply(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}
