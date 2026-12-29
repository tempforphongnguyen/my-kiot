use super::{
    IdPath, access, conflict, invalid,
    model::{self, Bill, BillRow},
    not_found, path,
};
pub(super) use crate::commands::reply;
use crate::{
    ApiError, ApiJson, App,
    commands::{Start, Write},
};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::Response,
};
use chrono::{DateTime, FixedOffset, NaiveDate, NaiveTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use sqlx::PgConnection;
use std::collections::HashSet;
use uuid::Uuid;

pub(super) async fn begin(
    app: &App,
    headers: &HeaderMap,
    branch: Uuid,
    cashier: bool,
    operation: &'static str,
    request: impl Serialize,
) -> Result<Start, ApiError> {
    let session = access(app, headers, branch, cashier).await?;
    Start::authorized(app, headers, branch, session, operation, request).await
}
impl Write {
    pub(super) async fn lock_bill(
        &mut self,
        id: Uuid,
        table_first: bool,
    ) -> Result<Bill, ApiError> {
        if table_first {
            // The table never changes once assigned. Acquire it before the bill for table lifecycle changes.
            let row = model::row(&mut self.tx, self.branch, id, "").await?;
            if let Some(table) = row.table_id {
                model::lock_table(&mut self.tx, self.branch, table).await?;
            }
        }
        model::bill(&mut self.tx, self.branch, id, "FOR UPDATE").await
    }
}

macro_rules! write_or_replay {
    ($start:expr, $status:expr) => {
        match $start.await? {
            Start::Action(command) => command,
            Start::Cached(body) => return Ok(reply($status, body)),
        }
    };
}

pub(super) fn require_open(row: &BillRow, version: i64) -> Result<(), ApiError> {
    if row.status != "open" {
        return Err(conflict(
            if row.status == "paid" {
                "BILL_ALREADY_PAID"
            } else {
                "BILL_NOT_OPEN"
            },
            "Bill đã chốt hoặc đã hủy",
        ));
    }
    if row.version != version {
        return Err(conflict(
            "BILL_VERSION_CONFLICT",
            "Bill đã thay đổi, vui lòng tải lại",
        ));
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Open {
    table_id: Uuid,
    guest_arrived_at: Option<DateTime<Utc>>,
}

pub(super) async fn open(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<Uuid>,
    ApiJson(body): ApiJson<Open>,
) -> Result<Response, ApiError> {
    let branch = path(route)?;
    let status = StatusCode::CREATED;
    let mut command = write_or_replay!(
        begin(&app, &headers, branch, false, "bill_opened", &body),
        status
    );
    model::lock_table(&mut command.tx, branch, body.table_id).await?;
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM bills WHERE branch_id=$1 AND table_id=$2 AND status='open')",
    )
    .bind(branch)
    .bind(body.table_id)
    .fetch_one(&mut *command.tx)
    .await?;
    if exists {
        return Err(conflict(
            "BILL_ALREADY_OPEN",
            "Bàn đã có bill mở, vui lòng tải lại",
        ));
    }
    let id = model::new_bill(
        &mut command.tx,
        branch,
        command.actor,
        Some(body.table_id),
        None,
        body.guest_arrived_at,
    )
    .await?;
    let bill = model::bill(&mut command.tx, branch, id, "").await?;
    command.finish("bill", id, status, json!(bill)).await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AddItem {
    expected_version: i64,
    menu_item_id: Uuid,
    quantity: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    expected_unit_price_vnd: Option<String>,
}

pub(super) async fn add_item(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<AddItem>,
) -> Result<Response, ApiError> {
    let (branch, id) = path(route)?;
    let status = StatusCode::CREATED;
    let mut command = write_or_replay!(
        begin(
            &app,
            &headers,
            branch,
            false,
            "bill_item_added",
            (id, &body)
        ),
        status
    );
    let bill = command.lock_bill(id, false).await?;
    require_open(&bill.row, body.expected_version)?;
    let menu = model::menu_item(&mut command.tx, branch, body.menu_item_id).await?;
    if let Some(shown) = &body.expected_unit_price_vnd
        && crate::catalog::price(shown)? != menu.price_vnd
    {
        return Err(conflict(
            "MENU_PRICE_CHANGED",
            "Giá món đã thay đổi. Hãy kiểm tra giá mới và thêm món lại",
        ));
    }
    model::add_menu_to_bill(&mut command.tx, branch, id, &menu, body.quantity).await?;
    model::recalculate(&mut command.tx, branch, id).await?;
    let updated = model::bill(&mut command.tx, branch, id, "").await?;
    command.finish("bill", id, status, json!(updated)).await
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum ItemChange {
    SetQuantity {
        expected_version: i64,
        quantity: i32,
    },
    Remove {
        expected_version: i64,
    },
}

pub(super) async fn change_item(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid, Uuid)>,
    ApiJson(body): ApiJson<ItemChange>,
) -> Result<Response, ApiError> {
    let (branch, id, item) = path(route)?;
    let status = StatusCode::OK;
    let mut command = write_or_replay!(
        begin(
            &app,
            &headers,
            branch,
            false,
            "bill_item_changed",
            (id, item, &body)
        ),
        status
    );
    let bill = command.lock_bill(id, false).await?;
    let expected = match body {
        ItemChange::SetQuantity {
            expected_version, ..
        }
        | ItemChange::Remove { expected_version } => expected_version,
    };
    require_open(&bill.row, expected)?;
    let line = bill
        .items
        .iter()
        .find(|line| line.id == item)
        .ok_or_else(not_found)?;
    match body {
        ItemChange::SetQuantity { quantity, .. } => {
            if line.is_gift {
                return Err(invalid(
                    "INVALID_BUSINESS_INPUT",
                    "Ghi món tặng bổ sung từ dòng món thường",
                ));
            }
            set_quantity(&mut command.tx, line, quantity).await?;
        }
        ItemChange::Remove { .. } => {
            sqlx::query("UPDATE bill_items SET removed_at=now() WHERE id=$1")
                .bind(line.id)
                .execute(&mut *command.tx)
                .await?;
        }
    }
    model::recalculate(&mut command.tx, branch, id).await?;
    let updated = model::bill(&mut command.tx, branch, id, "").await?;
    command.finish("bill", id, status, json!(updated)).await
}

pub(super) async fn set_quantity(
    db: &mut PgConnection,
    line: &model::Item,
    quantity: i32,
) -> Result<(), ApiError> {
    let total = model::line_total(line.unit_price_vnd, quantity, line.is_gift)?;
    sqlx::query("UPDATE bill_items SET quantity=$1,line_total_vnd=$2 WHERE id=$3")
        .bind(quantity)
        .bind(total)
        .bind(line.id)
        .execute(db)
        .await?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct CancelEmpty {
    expected_version: i64,
    reason: Option<String>,
}

pub(super) async fn cancel_empty(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<CancelEmpty>,
) -> Result<Response, ApiError> {
    let (branch, id) = path(route)?;
    let status = StatusCode::OK;
    let mut command = write_or_replay!(
        begin(
            &app,
            &headers,
            branch,
            false,
            "bill_cancelled_empty",
            (id, &body)
        ),
        status
    );
    let before = command.lock_bill(id, true).await?;
    require_open(&before.row, body.expected_version)?;
    if !before.items.is_empty() {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Chỉ hủy bill mở không còn món",
        ));
    }
    if body
        .reason
        .as_ref()
        .is_some_and(|value| value.chars().count() > 1000)
    {
        return Err(ApiError::invalid());
    }
    sqlx::query(
        "UPDATE bills SET status='cancelled',version=version+1 WHERE branch_id=$1 AND id=$2",
    )
    .bind(branch)
    .bind(id)
    .execute(&mut *command.tx)
    .await?;
    let after = model::bill(&mut command.tx, branch, id, "").await?;
    history(
        &mut command,
        "cancel_empty",
        &before,
        &after,
        body.reason.as_deref(),
    )
    .await?;
    command.finish("bill", id, status, json!(after)).await
}

pub(super) async fn history(
    command: &mut Write,
    action: &str,
    before: &Bill,
    after: &Bill,
    reason: Option<&str>,
) -> Result<Value, ApiError> {
    let before_snapshot = before.snapshot();
    let after_snapshot = after.snapshot();
    let difference = after.row.effective_total_vnd - before.row.effective_total_vnd;
    let at: DateTime<Utc> = sqlx::query_scalar("INSERT INTO bill_history (id,branch_id,bill_id,version,action,before_snapshot,after_snapshot,difference_vnd,reason,acted_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING acted_at")
        .bind(Uuid::new_v4()).bind(after.row.branch_id).bind(after.row.id).bind(after.row.version).bind(action)
        .bind(&before_snapshot).bind(&after_snapshot).bind(difference)
        .bind(reason).bind(command.actor).fetch_one(&mut *command.tx).await?;
    Ok(
        json!({"version": after.row.version, "action": action, "before": before_snapshot, "after": after_snapshot,
        "differenceVnd": difference.to_string(), "reason": reason, "actedBy": command.actor, "actedAt": at}),
    )
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SplitItem {
    item_id: Uuid,
    quantity: i32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Split {
    expected_version: i64,
    items: Vec<SplitItem>,
}

pub(super) async fn split(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Split>,
) -> Result<Response, ApiError> {
    let (branch, id) = path(route)?;
    let status = StatusCode::CREATED;
    let mut command = write_or_replay!(
        begin(&app, &headers, branch, true, "bill_split", (id, &body)),
        status
    );
    let source = command.lock_bill(id, true).await?;
    require_open(&source.row, body.expected_version)?;
    let table = source
        .row
        .table_id
        .ok_or_else(|| invalid("INVALID_BUSINESS_INPUT", "Bill tách phải thuộc một bàn"))?;
    if !(1..=100).contains(&body.items.len()) {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Chọn từ 1 đến 100 dòng món",
        ));
    }
    let mut chosen = HashSet::new();
    let mut moves = Vec::new();
    let mut fully_moved = 0;
    for entry in body.items {
        let line = source
            .items
            .iter()
            .find(|line| line.id == entry.item_id)
            .ok_or_else(|| invalid("INVALID_BUSINESS_INPUT", "Món tách không thuộc bill"))?;
        if !chosen.insert(line.id) || entry.quantity <= 0 || entry.quantity > line.quantity {
            return Err(invalid(
                "INVALID_BUSINESS_INPUT",
                "Số lượng tách không hợp lệ",
            ));
        }
        if entry.quantity == line.quantity {
            fully_moved += 1;
        }
        moves.push((line, entry.quantity));
    }
    if fully_moved == source.items.len() {
        return Err(invalid(
            "SPLIT_WOULD_EMPTY_BILL",
            "Bill gốc phải còn ít nhất một món",
        ));
    }
    let child = model::new_bill(
        &mut command.tx,
        branch,
        command.actor,
        Some(table),
        Some(id),
        source.row.guest_arrived_at,
    )
    .await?;
    for (line, quantity) in moves {
        let moved_total = model::line_total(line.unit_price_vnd, quantity, line.is_gift)?;
        sqlx::query("INSERT INTO bill_items (id,branch_id,bill_id,branch_menu_item_id,source_bill_item_id,item_name_snapshot,unit_price_vnd,quantity,is_gift,line_total_vnd,gift_event_id)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)")
            .bind(Uuid::new_v4()).bind(branch).bind(child).bind(line.branch_menu_item_id).bind(line.id).bind(&line.name)
            .bind(line.unit_price_vnd).bind(quantity).bind(line.is_gift).bind(moved_total).bind(line.gift_event_id).execute(&mut *command.tx).await?;
        if quantity == line.quantity {
            sqlx::query("UPDATE bill_items SET removed_at=now() WHERE id=$1")
                .bind(line.id)
                .execute(&mut *command.tx)
                .await?;
        } else {
            set_quantity(&mut command.tx, line, line.quantity - quantity).await?;
        }
    }
    model::recalculate(&mut command.tx, branch, id).await?;
    model::recalculate(&mut command.tx, branch, child).await?;
    let parent = model::bill(&mut command.tx, branch, id, "").await?;
    let child_bill = model::bill(&mut command.tx, branch, child, "").await?;
    command
        .finish(
            "bill",
            id,
            status,
            json!({"originalBill": parent, "newBill": child_bill}),
        )
        .await
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "mode",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Cash {
    Direct {
        expected_version: i64,
        confirmed_total_vnd: String,
    },
    ManualBackfill {
        expected_version: i64,
        confirmed_total_vnd: String,
        received_at: DateTime<Utc>,
    },
}

fn total(value: &str) -> Result<i64, ApiError> {
    if value.is_empty()
        || value.len() > 19
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(ApiError::invalid());
    }
    value.parse().map_err(|_| ApiError::invalid())
}

pub(super) fn business_date(at: DateTime<Utc>) -> Result<NaiveDate, ApiError> {
    let local = at.with_timezone(&FixedOffset::east_opt(7 * 3600).expect("Vietnam offset"));
    let opening = NaiveTime::from_hms_opt(7, 0, 0).unwrap();
    let last_minute = NaiveTime::from_hms_opt(1, 31, 0).unwrap();
    if local.time() >= opening {
        return Ok(local.date_naive());
    }
    if local.time() < last_minute {
        return local.date_naive().pred_opt().ok_or_else(ApiError::invalid);
    }
    Err(invalid(
        "INVALID_BUSINESS_INPUT",
        "Giờ thực thu nằm ngoài khung ca kinh doanh",
    ))
}

async fn close(
    command: &mut Write,
    before: Bill,
    confirmed: i64,
    actual: Option<DateTime<Utc>>,
) -> Result<Value, ApiError> {
    if before.items.is_empty() {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Bill phải có món để chốt",
        ));
    }
    if confirmed != before.row.effective_total_vnd {
        return Err(conflict(
            "BILL_TOTAL_CHANGED",
            "Số tiền xác nhận khác tổng bill, vui lòng đối chiếu",
        ));
    }
    let id = before.row.id;
    let recorded = Utc::now();
    let received = actual.unwrap_or(recorded);
    let mode = if actual.is_some() {
        "manual_backfill"
    } else {
        "direct"
    };
    if received > recorded {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Giờ thực thu không được nằm trong tương lai",
        ));
    }
    let day = business_date(received)?;
    let payment = Uuid::new_v4();
    sqlx::query("INSERT INTO payments (id,branch_id,bill_id,amount_vnd,collection_mode,received_at,recorded_at,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(payment).bind(command.branch).bind(id).bind(confirmed).bind(mode).bind(received).bind(recorded).bind(command.actor)
        .execute(&mut *command.tx).await?;
    sqlx::query("UPDATE bills SET status='paid',closed_at=$1,business_date=$2,version=version+1 WHERE branch_id=$3 AND id=$4")
        .bind(received).bind(day).bind(command.branch).bind(id).execute(&mut *command.tx).await?;
    let after = model::bill(&mut command.tx, command.branch, id, "").await?;
    history(command, "close", &before, &after, None).await?;
    Ok(
        json!({"bill": after, "payment": {"id": payment, "amountVnd": confirmed.to_string(), "mode": mode, "receivedAt": received, "recordedAt": recorded}}),
    )
}

pub(super) async fn collect(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<(Uuid, Uuid)>,
    ApiJson(body): ApiJson<Cash>,
) -> Result<Response, ApiError> {
    let (branch, id) = path(route)?;
    let status = StatusCode::CREATED;
    let mut command = write_or_replay!(
        begin(
            &app,
            &headers,
            branch,
            true,
            "bill_cash_collected",
            (id, &body)
        ),
        status
    );
    let (version, amount, received) = match body {
        Cash::Direct {
            expected_version,
            confirmed_total_vnd,
        } => (expected_version, confirmed_total_vnd, None),
        Cash::ManualBackfill {
            expected_version,
            confirmed_total_vnd,
            received_at,
        } => (expected_version, confirmed_total_vnd, Some(received_at)),
    };
    let bill = command.lock_bill(id, true).await?;
    require_open(&bill.row, version)?;
    let result = close(&mut command, bill, total(&amount)?, received).await?;
    command.finish("bill", id, status, result).await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ItemInput {
    menu_item_id: Uuid,
    quantity: i32,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Backfill {
    received_at: DateTime<Utc>,
    confirmed_total_vnd: String,
    guest_arrived_at: Option<DateTime<Utc>>,
    table_id: Option<Uuid>,
    items: Vec<ItemInput>,
}

pub(super) async fn backfill(
    State(app): State<App>,
    headers: HeaderMap,
    route: IdPath<Uuid>,
    ApiJson(body): ApiJson<Backfill>,
) -> Result<Response, ApiError> {
    let branch = path(route)?;
    let status = StatusCode::CREATED;
    let mut command = write_or_replay!(
        begin(&app, &headers, branch, true, "bill_backfilled", &body),
        status
    );
    if !(1..=100).contains(&body.items.len()) {
        return Err(invalid(
            "INVALID_BUSINESS_INPUT",
            "Nhập từ 1 đến 100 dòng món",
        ));
    }
    if let Some(table) = body.table_id {
        model::lock_table(&mut command.tx, branch, table).await?;
        let exists = sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM bills WHERE branch_id=$1 AND table_id=$2 AND status='open')")
            .bind(branch).bind(table).fetch_one(&mut *command.tx).await?;
        if exists {
            return Err(conflict(
                "BILL_ALREADY_OPEN",
                "Bàn đã có bill mở. Nếu đúng giao dịch, hãy nhập bù trên bill đó",
            ));
        }
    }
    let id = model::new_bill(
        &mut command.tx,
        branch,
        command.actor,
        body.table_id,
        None,
        body.guest_arrived_at,
    )
    .await?;
    let menu_ids: Vec<Uuid> = body.items.iter().map(|line| line.menu_item_id).collect();
    let menu = sqlx::query_as::<_, model::Menu>(&format!(
        "{} AND m.id=ANY($3)",
        model::HISTORICAL_MENU_SQL
    ))
    .bind(branch)
    .bind(body.received_at)
    .bind(&menu_ids)
    .fetch_all(&mut *command.tx)
    .await?;
    for line in body.items {
        let item = menu.iter().find(|item| item.id == line.menu_item_id).ok_or_else(|| {
            invalid("MENU_HISTORY_UNAVAILABLE", "Không có giá bán của món tại giờ thực thu. Hãy kiểm tra lại bill giấy và thời điểm")
        })?;
        model::add_menu_to_bill(&mut command.tx, branch, id, item, line.quantity).await?;
    }
    model::recalculate(&mut command.tx, branch, id).await?;
    let bill = model::bill(&mut command.tx, branch, id, "").await?;
    let result = close(
        &mut command,
        bill,
        total(&body.confirmed_total_vnd)?,
        Some(body.received_at),
    )
    .await?;
    command.finish("bill", id, status, result).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vietnam_day_crosses_midnight_and_month() {
        let at = "2026-06-01T01:30:00+07:00".parse().unwrap();
        assert_eq!(business_date(at).ok().unwrap().to_string(), "2026-05-31");
        let at = "2026-06-01T07:00:00+07:00".parse().unwrap();
        assert_eq!(business_date(at).ok().unwrap().to_string(), "2026-06-01");
        assert!(business_date("2026-06-01T01:31:00+07:00".parse().unwrap()).is_err());
    }

    #[test]
    fn amounts_use_exact_vnd() {
        assert_eq!(total("9007199254740993").ok(), Some(9007199254740993));
        assert!(total("12.50").is_err());
        assert!(model::line_total(i64::MAX, 2, false).is_err());
    }
}
