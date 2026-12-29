use crate::{
    ApiError, ApiJson, App, check_origin,
    operations::{Branch, Role, accessible_branches},
};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Duration, Utc};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool};
use subtle::ConstantTimeEq;
use uuid::Uuid;

const COOKIE: &str = "kiot_session";
const IDLE_MINUTES: i64 = 30;

#[derive(FromRow)]
struct User {
    id: Uuid,
    password_hash: String,
    active: bool,
}

#[derive(FromRow)]
pub(crate) struct Session {
    id: Uuid,
    pub(crate) user_id: Uuid,
    pub(crate) role: Role,
    pub(crate) must_change_password: bool,
    active: bool,
    display_name: String,
    password_hash: String,
    csrf_token: String,
    last_activity_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionView {
    user_id: Uuid,
    display_name: String,
    role: Role,
    branches: Vec<Branch>,
    csrf_token: String,
    idle_expires_at: DateTime<Utc>,
    must_change_password: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Login {
    login_name: String,
    password: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PasswordChange {
    current_password: String,
    new_password: String,
}

pub(crate) fn random_token() -> String {
    let mut bytes = [0_u8; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes
        .into_iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

pub(crate) fn password_hash(
    password: &str,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|value| value.to_string())
        .map_err(|_| "password hashing failed".into())
}

fn auth_required() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "AUTH_REQUIRED",
        "Vui lòng đăng nhập",
    )
}

fn expired() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "SESSION_EXPIRED",
        "Phiên đã hết hạn",
    )
}

fn invalid_credentials() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        "INVALID_CREDENTIALS",
        "Thông tin đăng nhập không hợp lệ",
    )
}

pub(crate) fn require_full(session: &Session) -> Result<(), ApiError> {
    if session.must_change_password {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "PASSWORD_CHANGE_REQUIRED",
            "Cần đổi mật khẩu trước khi tiếp tục",
        ));
    }
    Ok(())
}

fn hash_failure() -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "INTERNAL_ERROR",
        "Không thể xử lý mật khẩu",
    )
}

async fn verify(password: String, hash: String) -> Result<bool, ApiError> {
    tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|h| {
            Argon2::default()
                .verify_password(password.as_bytes(), &h)
                .is_ok()
        })
    })
    .await
    .map_err(|_| hash_failure())
}

fn cookie_token(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(';'))
        .filter_map(|value| value.trim().split_once('='))
        .filter_map(|(key, value)| (key == COOKIE).then_some(value));
    let token = values.next()?;
    if values.next().is_some()
        || token.len() != 64
        || !token.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return None;
    }
    Some(token)
}

fn digest(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}

fn cookie(token: &str, clear: bool) -> HeaderValue {
    let value = format!(
        "{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax{}",
        if clear { "; Max-Age=0" } else { "" }
    );
    HeaderValue::from_str(&value).expect("cookie is fixed text and hex")
}

async fn load(db: &PgPool, token: &str) -> Result<Session, ApiError> {
    let session = sqlx::query_as::<_, Session>(
        "SELECT s.id, s.user_id, s.csrf_token, s.last_activity_at, s.revoked_at,
         u.role_code AS role, u.must_change_password, u.active, u.display_name, u.password_hash
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_digest = $1",
    )
    .bind(digest(token))
    .fetch_optional(db)
    .await?
    .ok_or_else(auth_required)?;
    if !session.active
        || session.revoked_at.is_some()
        || !within_idle(session.last_activity_at, Utc::now())
    {
        return Err(expired());
    }
    Ok(session)
}

fn within_idle(last: DateTime<Utc>, now: DateTime<Utc>) -> bool {
    now < last + Duration::minutes(IDLE_MINUTES)
}

pub(crate) async fn authenticate(app: &App, headers: &HeaderMap) -> Result<Session, ApiError> {
    load(&app.db, cookie_token(headers).ok_or_else(auth_required)?).await
}

pub(crate) fn csrf(app: &App, headers: &HeaderMap, session: &Session) -> Result<(), ApiError> {
    check_origin(app, headers)?;
    let value = headers
        .get("x-csrf-token")
        .map(HeaderValue::as_bytes)
        .unwrap_or_default();
    if bool::from(session.csrf_token.as_bytes().ct_eq(value)) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::FORBIDDEN,
        "CSRF_INVALID",
        "Yêu cầu chưa được xác minh",
    ))
}

async fn view(app: &App, session: Session) -> Result<SessionView, ApiError> {
    let branches = if session.must_change_password {
        Vec::new()
    } else {
        accessible_branches(&app.db, &session).await?
    };
    Ok(SessionView {
        user_id: session.user_id,
        display_name: session.display_name,
        role: session.role,
        branches,
        csrf_token: session.csrf_token,
        idle_expires_at: session.last_activity_at + Duration::minutes(IDLE_MINUTES),
        must_change_password: session.must_change_password,
    })
}

pub(crate) async fn login(
    State(app): State<App>,
    headers: HeaderMap,
    ApiJson(input): ApiJson<Login>,
) -> Result<Response, ApiError> {
    check_origin(&app, &headers)?;
    let name = input.login_name.trim().to_ascii_lowercase();
    if name.is_empty()
        || name.len() > 128
        || input.password.is_empty()
        || input.password.len() > 1024
    {
        return Err(invalid_credentials());
    }
    let attempts: i32 = sqlx::query_scalar(
        "INSERT INTO login_attempts VALUES ($1, now(), 1)
         ON CONFLICT (login_name) DO UPDATE SET
           attempts = CASE WHEN login_attempts.window_started_at <= now() - interval '5 minutes' THEN 1 ELSE LEAST(login_attempts.attempts + 1, 11) END,
           window_started_at = CASE WHEN login_attempts.window_started_at <= now() - interval '5 minutes' THEN now() ELSE login_attempts.window_started_at END
         RETURNING attempts"
    ).bind(&name).fetch_one(&app.db).await?;
    if attempts > 10 {
        return Err(ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "LOGIN_RATE_LIMITED",
            "Thử lại sau vài phút",
        ));
    }
    let user = sqlx::query_as::<_, User>(
        "SELECT id, password_hash, active FROM users WHERE login_name = $1",
    )
    .bind(&name)
    .fetch_optional(&app.db)
    .await?;
    let hash = user
        .as_ref()
        .map_or(&app.dummy_hash, |user| &user.password_hash)
        .clone();
    let matches = verify(input.password, hash).await?;
    let Some(user) = user.filter(|user| user.active && matches) else {
        tracing::info!("login rejected");
        return Err(invalid_credentials());
    };
    let token = random_token();
    let mut tx = app.db.begin().await?;
    let unchanged = sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM users WHERE id = $1 AND active AND password_hash = $2 FOR UPDATE",
    )
    .bind(user.id)
    .bind(&user.password_hash)
    .fetch_optional(&mut *tx)
    .await?;
    if unchanged.is_none() {
        return Err(invalid_credentials());
    }
    // End the previous session for this browser, without ending the user's other devices.
    if let Some(previous) = cookie_token(&headers) {
        sqlx::query("UPDATE sessions SET revoked_at = now() WHERE token_digest = $1 AND user_id = $2 AND revoked_at IS NULL")
            .bind(digest(previous)).bind(user.id).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT INTO sessions (id, user_id, token_digest, csrf_token, created_at, last_activity_at) VALUES ($1,$2,$3,$4,now(),now())")
        .bind(Uuid::new_v4()).bind(user.id).bind(digest(&token)).bind(random_token()).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM login_attempts WHERE login_name = $1")
        .bind(&name)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, user.id, "session_created").await?;
    tx.commit().await?;
    let value = view(&app, load(&app.db, &token).await?).await?;
    Ok(([(header::SET_COOKIE, cookie(&token, false))], Json(value)).into_response())
}

pub(crate) async fn current(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Json<SessionView>, ApiError> {
    Ok(Json(view(&app, authenticate(&app, &headers).await?).await?))
}

pub(crate) async fn logout(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let session = authenticate(&app, &headers).await?;
    csrf(&app, &headers, &session)?;
    let mut tx = app.db.begin().await?;
    sqlx::query("UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL")
        .bind(session.id)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, session.user_id, "session_revoked").await?;
    tx.commit().await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie("", true))],
    )
        .into_response())
}

pub(crate) async fn activity(
    State(app): State<App>,
    headers: HeaderMap,
) -> Result<Json<serde_json::Value>, ApiError> {
    let session = authenticate(&app, &headers).await?;
    require_full(&session)?;
    csrf(&app, &headers, &session)?;
    let last: DateTime<Utc> = sqlx::query_scalar(
        "UPDATE sessions SET last_activity_at = CASE WHEN last_activity_at <= now() - interval '15 seconds' THEN now() ELSE last_activity_at END
         WHERE id = $1 AND revoked_at IS NULL AND last_activity_at > now() - interval '30 minutes' RETURNING last_activity_at"
    ).bind(session.id).fetch_optional(&app.db).await?.ok_or_else(expired)?;
    Ok(Json(
        serde_json::json!({"idleExpiresAt": last + Duration::minutes(IDLE_MINUTES)}),
    ))
}

pub(crate) async fn change_password(
    State(app): State<App>,
    headers: HeaderMap,
    ApiJson(input): ApiJson<PasswordChange>,
) -> Result<Response, ApiError> {
    let session = authenticate(&app, &headers).await?;
    csrf(&app, &headers, &session)?;
    if input.current_password.is_empty()
        || input.current_password.len() > 1024
        || input.new_password.chars().count() < 15
        || input.new_password.len() > 1024
        || input.current_password == input.new_password
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "INVALID_BUSINESS_INPUT",
            "Mật khẩu mới phải khác và có ít nhất 15 ký tự",
        ));
    }
    if !verify(input.current_password, session.password_hash.clone()).await? {
        return Err(invalid_credentials());
    }
    let hash = tokio::task::spawn_blocking(move || password_hash(&input.new_password))
        .await
        .map_err(|_| hash_failure())?
        .map_err(|_| hash_failure())?;
    let mut tx = app.db.begin().await?;
    let updated = sqlx::query("UPDATE users SET password_hash=$1, must_change_password=false WHERE id=$2 AND password_hash=$3 AND active")
        .bind(hash).bind(session.user_id).bind(&session.password_hash).execute(&mut *tx).await?;
    if updated.rows_affected() != 1 {
        return Err(auth_required());
    }
    let valid = sqlx::query_scalar::<_, Uuid>("SELECT id FROM sessions WHERE id=$1 AND revoked_at IS NULL AND last_activity_at > now() - interval '30 minutes' FOR UPDATE")
        .bind(session.id).fetch_optional(&mut *tx).await?;
    if valid.is_none() {
        return Err(expired());
    }
    sqlx::query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL")
        .bind(session.user_id)
        .execute(&mut *tx)
        .await?;
    audit(&mut tx, session.user_id, "password_changed").await?;
    tx.commit().await?;
    Ok((
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie("", true))],
    )
        .into_response())
}

async fn audit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    user: Uuid,
    action: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query("INSERT INTO audit_logs(id, actor_id, action, entity_type, entity_id, recorded_at) VALUES($1,$2,$3,'user',$2,now())")
        .bind(Uuid::new_v4()).bind(user).bind(action).execute(&mut **tx).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expires_exactly_at_thirty_minutes() {
        let start = Utc::now();
        assert!(within_idle(start, start + Duration::seconds(1799)));
        assert!(!within_idle(start, start + Duration::seconds(1800)));
    }

    #[test]
    fn password_hash_verifies_without_storing_plaintext() {
        let password = random_token();
        let hash = password_hash(&password).unwrap();
        assert!(!hash.contains(&password));
        assert!(
            Argon2::default()
                .verify_password(password.as_bytes(), &PasswordHash::new(&hash).unwrap())
                .is_ok()
        );
    }
}
