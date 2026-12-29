mod account_admin;
mod accounts;
mod catalog;
mod commands;
mod inventory;
mod operations;
mod reporting;
mod sales;
mod seed;
mod shifts;
mod stock_catalog;

use axum::{
    Json, Router,
    extract::{FromRequest, Request, State},
    http::{HeaderMap, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Serialize, de::DeserializeOwned};
use sqlx::{
    PgPool,
    postgres::{PgConnectOptions, PgPoolOptions},
};
use std::{env, error::Error, fs, time::Duration};
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

#[derive(Clone)]
struct App {
    db: PgPool,
    local_port: u16,
    dummy_hash: String,
}

struct ApiError {
    status: StatusCode,
    code: &'static str,
    title: &'static str,
}

impl ApiError {
    const fn new(status: StatusCode, code: &'static str, title: &'static str) -> Self {
        Self {
            status,
            code,
            title,
        }
    }
    const fn invalid() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "INVALID_REQUEST",
            "Dữ liệu nhập không hợp lệ",
        )
    }
}

impl From<sqlx::Error> for ApiError {
    fn from(error: sqlx::Error) -> Self {
        tracing::error!(
            category = if error.as_database_error().is_some() {
                "database"
            } else {
                "connection"
            },
            "database request failed"
        );
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL_ERROR",
            "Không thể xử lý yêu cầu",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = Json(serde_json::json!({
            "type": "about:blank", "title": self.title, "status": self.status.as_u16(),
            "code": self.code, "requestId": Uuid::new_v4()
        }));
        (
            self.status,
            [(header::CONTENT_TYPE, "application/problem+json")],
            body,
        )
            .into_response()
    }
}

struct ApiJson<T>(T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for ApiJson<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        Json::<T>::from_request(request, state)
            .await
            .map(|Json(value)| Self(value))
            .map_err(|_| ApiError::invalid())
    }
}

fn check_origin(app: &App, headers: &HeaderMap) -> Result<(), ApiError> {
    if matches_local_origin(app.local_port, headers) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::FORBIDDEN,
        "CSRF_INVALID",
        "Nguồn yêu cầu không hợp lệ",
    ))
}

fn matches_local_origin(port: u16, headers: &HeaderMap) -> bool {
    let mut hosts = headers.get_all(header::HOST).iter();
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let (Some(host), Some(origin)) = (hosts.next(), origins.next()) else {
        return false;
    };
    if hosts.next().is_some() || origins.next().is_some() {
        return false;
    }

    ["localhost", "127.0.0.1"].into_iter().any(|name| {
        let authority = format!("{name}:{port}");
        host.as_bytes() == authority.as_bytes()
            && origin.as_bytes() == format!("http://{authority}").as_bytes()
    })
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
    database: &'static str,
}

async fn health(State(app): State<App>) -> (StatusCode, Json<Health>) {
    let healthy = tokio::time::timeout(
        Duration::from_secs(2),
        sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&app.db),
    )
    .await;
    if matches!(healthy, Ok(Ok(1))) {
        (
            StatusCode::OK,
            Json(Health {
                status: "ok",
                database: "ok",
            }),
        )
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(Health {
                status: "unavailable",
                database: "unavailable",
            }),
        )
    }
}

async fn api_not_found() -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "RESOURCE_NOT_FOUND",
        "Không tìm thấy tài nguyên",
    )
}

fn router(app: App, web_dir: &str) -> Router {
    let api = Router::new()
        .route("/health", get(health))
        .route(
            "/auth/session",
            get(accounts::current)
                .post(accounts::login)
                .delete(accounts::logout),
        )
        .route("/auth/session/activity", post(accounts::activity))
        .route("/auth/password-change", post(accounts::change_password))
        .route("/branches", get(operations::list_branches))
        .route("/branches/{branch_id}/tables", get(operations::list_tables))
        .merge(sales::routes())
        .merge(inventory::routes())
        .merge(reporting::routes())
        .merge(account_admin::routes())
        .merge(shifts::routes())
        .merge(catalog::routes())
        .merge(stock_catalog::routes())
        .fallback(api_not_found)
        .layer(middleware::from_fn(
            |request: Request, next: middleware::Next| async move {
                let mut response = next.run(request).await;
                response.headers_mut().insert(
                    header::CACHE_CONTROL,
                    "no-store".parse().expect("static value"),
                );
                response
            },
        ));
    Router::new()
        .nest("/api/v1", api)
        .fallback_service(
            ServeDir::new(web_dir).fallback(ServeFile::new(format!("{web_dir}/index.html"))),
        )
        .with_state(app)
}

async fn pool() -> Result<PgPool, Box<dyn Error + Send + Sync>> {
    let password = fs::read_to_string(env::var("DB_PASSWORD_FILE")?)?;
    let options = PgConnectOptions::new()
        .host(&env::var("DB_HOST")?)
        .username(&env::var("DB_USER")?)
        .database(&env::var("DB_NAME")?)
        .password(password.trim_end_matches(['\r', '\n']));
    Ok(PgPoolOptions::new()
        .max_connections(10)
        .acquire_timeout(Duration::from_secs(3))
        .connect_with(options)
        .await?)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error + Send + Sync>> {
    tracing_subscriber::fmt::init();
    let db = pool().await?;
    match env::args().nth(1).as_deref() {
        Some("migrate") => sqlx::migrate!().run(&db).await?,
        Some("seed") => seed::run(&db, &env::var("DEMO_ACCOUNTS_FILE")?).await?,
        Some(_) => return Err("unknown command".into()),
        None => {
            let origin = env::var("APP_ORIGIN")?;
            let port: u16 = origin
                .strip_prefix("http://localhost:")
                .ok_or("M0 requires http://localhost:<port>")?
                .parse()?;
            if port == 0 || origin != format!("http://localhost:{port}") {
                return Err("invalid M0 app origin".into());
            }
            let dummy_hash = accounts::password_hash(&accounts::random_token())?;
            let app = App {
                db,
                local_port: port,
                dummy_hash,
            };
            let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
            tracing::info!(port, "M0 local application ready");
            axum::serve(listener, router(app, &env::var("WEB_DIR")?))
                .with_graceful_shutdown(async {
                    let _ = tokio::signal::ctrl_c().await;
                })
                .await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_must_match_the_requested_loopback_host_and_port() {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, "localhost:18081".parse().unwrap());
        assert!(!matches_local_origin(18081, &headers));
        headers.insert(header::ORIGIN, "http://localhost:18081".parse().unwrap());
        assert!(matches_local_origin(18081, &headers));
        headers.insert(header::ORIGIN, "http://127.0.0.1:18081".parse().unwrap());
        assert!(!matches_local_origin(18081, &headers));
        headers.insert(header::HOST, "127.0.0.1:18081".parse().unwrap());
        assert!(matches_local_origin(18081, &headers));
        assert!(!matches_local_origin(18082, &headers));
        headers.append(header::ORIGIN, "http://example.test".parse().unwrap());
        assert!(!matches_local_origin(18081, &headers));
    }
}
