use super::{invalid, not_found};
use crate::ApiError;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Serialize, Serializer};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use uuid::Uuid;

pub(super) fn money<S: Serializer>(value: &i64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&value.to_string())
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct BillRow {
    pub id: Uuid,
    pub branch_id: Uuid,
    pub table_id: Option<Uuid>,
    pub parent_bill_id: Option<Uuid>,
    #[serde(serialize_with = "money")]
    pub bill_no: i64,
    pub status: String,
    pub version: i64,
    pub guest_arrived_at: Option<DateTime<Utc>>,
    pub opened_at: DateTime<Utc>,
    pub closed_at: Option<DateTime<Utc>>,
    pub business_date: Option<NaiveDate>,
    #[serde(serialize_with = "money")]
    pub effective_total_vnd: i64,
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Item {
    pub id: Uuid,
    pub menu_item_id: Uuid,
    pub name: String,
    pub quantity: i32,
    #[serde(serialize_with = "money")]
    pub unit_price_vnd: i64,
    #[serde(serialize_with = "money")]
    pub line_total_vnd: i64,
    pub is_gift: bool,
    #[serde(skip)]
    pub branch_menu_item_id: Uuid,
    #[serde(skip)]
    pub gift_event_id: Option<Uuid>,
}

#[derive(Serialize)]
pub(super) struct Bill {
    #[serde(flatten)]
    pub row: BillRow,
    pub items: Vec<Item>,
}

impl Bill {
    pub(super) fn snapshot(&self) -> Value {
        json!({"status": self.row.status, "version": self.row.version,
            "businessDate": self.row.business_date, "effectiveTotalVnd": self.row.effective_total_vnd.to_string(), "items": self.items})
    }
}

pub(super) const BILL_COLUMNS: &str = "id,branch_id,table_id,parent_bill_id,bill_no,status,version,guest_arrived_at,opened_at,closed_at,business_date,effective_total_vnd";

pub(super) async fn row(
    db: &mut PgConnection,
    branch: Uuid,
    id: Uuid,
    lock: &str,
) -> Result<BillRow, ApiError> {
    let sql = format!("SELECT {BILL_COLUMNS} FROM bills WHERE branch_id=$1 AND id=$2 {lock}");
    sqlx::query_as::<_, BillRow>(&sql)
        .bind(branch)
        .bind(id)
        .fetch_optional(db)
        .await?
        .ok_or_else(not_found)
}

pub(super) async fn with_items(db: &mut PgConnection, row: BillRow) -> Result<Bill, ApiError> {
    let items = sqlx::query_as::<_, Item>(
        "SELECT i.id,m.menu_item_id,i.item_name_snapshot AS name,i.quantity,i.unit_price_vnd,
         i.line_total_vnd,i.is_gift,i.branch_menu_item_id,i.gift_event_id
         FROM bill_items i JOIN branch_menu_items m ON m.branch_id=i.branch_id AND m.id=i.branch_menu_item_id
         WHERE i.branch_id=$1 AND i.bill_id=$2 AND i.removed_at IS NULL ORDER BY i.id"
    ).bind(row.branch_id).bind(row.id).fetch_all(db).await?;
    Ok(Bill { row, items })
}

pub(super) async fn bill(
    db: &mut PgConnection,
    branch: Uuid,
    id: Uuid,
    lock: &str,
) -> Result<Bill, ApiError> {
    let row = row(db, branch, id, lock).await?;
    with_items(db, row).await
}

#[derive(FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Menu {
    pub id: Uuid,
    pub code: String,
    pub name: String,
    #[serde(serialize_with = "money")]
    pub price_vnd: i64,
    #[serde(skip)]
    pub branch_item: Uuid,
}

pub(super) const MENU_SQL: &str = "SELECT m.id,m.code,m.name,bm.price_vnd,bm.id AS branch_item
    FROM branch_menu_items bm JOIN menu_items m ON m.id=bm.menu_item_id
    WHERE bm.branch_id=$1 AND bm.active AND m.active";

pub(super) async fn menu_item(
    db: &mut PgConnection,
    branch: Uuid,
    item: Uuid,
) -> Result<Menu, ApiError> {
    sqlx::query_as::<_, Menu>(&format!("{MENU_SQL} AND m.id=$2"))
        .bind(branch)
        .bind(item)
        .fetch_optional(db)
        .await?
        .ok_or_else(|| {
            invalid(
                "INVALID_BUSINESS_INPUT",
                "Món không có trong menu của chi nhánh",
            )
        })
}

pub(super) const HISTORICAL_MENU_SQL: &str =
    "SELECT m.id,m.code,v.name,p.price_vnd,bm.id AS branch_item
    FROM branch_menu_items bm JOIN menu_items m ON m.id=bm.menu_item_id
    JOIN LATERAL (
        SELECT name,active FROM menu_item_versions WHERE menu_item_id=m.id AND effective_at <= $2
        ORDER BY effective_at DESC LIMIT 1
    ) v ON v.active
    JOIN LATERAL (
        SELECT price_vnd,active FROM branch_menu_versions WHERE branch_id=bm.branch_id
        AND branch_menu_item_id=bm.id AND effective_at <= $2 ORDER BY effective_at DESC LIMIT 1
    ) p ON p.active WHERE bm.branch_id=$1";
pub(super) async fn lock_table(
    db: &mut PgConnection,
    branch: Uuid,
    table: Uuid,
) -> Result<(), ApiError> {
    sqlx::query_scalar::<_, Uuid>(
        "SELECT id FROM dining_tables WHERE branch_id=$1 AND id=$2 AND active FOR UPDATE",
    )
    .bind(branch)
    .bind(table)
    .fetch_optional(db)
    .await?
    .ok_or_else(not_found)?;
    Ok(())
}

pub(super) async fn new_bill(
    db: &mut PgConnection,
    branch: Uuid,
    user: Uuid,
    table: Option<Uuid>,
    parent: Option<Uuid>,
    arrived: Option<DateTime<Utc>>,
) -> Result<Uuid, ApiError> {
    let id = Uuid::new_v4();
    sqlx::query("INSERT INTO bills (id,branch_id,table_id,parent_bill_id,guest_arrived_at,created_by) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(id).bind(branch).bind(table).bind(parent).bind(arrived).bind(user).execute(db).await?;
    Ok(id)
}

pub(super) fn line_total(price: i64, quantity: i32, is_gift: bool) -> Result<i64, ApiError> {
    if quantity <= 0 {
        return Err(invalid("INVALID_BUSINESS_INPUT", "Số lượng phải lớn hơn 0"));
    }
    if is_gift {
        return Ok(0);
    }
    price
        .checked_mul(i64::from(quantity))
        .ok_or_else(amount_overflow)
}

pub(super) fn amount_overflow() -> ApiError {
    invalid("INVALID_BUSINESS_INPUT", "Số tiền vượt giới hạn cho phép")
}

pub(super) async fn add_menu_to_bill(
    db: &mut PgConnection,
    branch: Uuid,
    bill: Uuid,
    menu: &Menu,
    quantity: i32,
) -> Result<(), ApiError> {
    let total = line_total(menu.price_vnd, quantity, false)?;
    sqlx::query("INSERT INTO bill_items (id,branch_id,bill_id,branch_menu_item_id,item_name_snapshot,unit_price_vnd,quantity,line_total_vnd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)")
        .bind(Uuid::new_v4()).bind(branch).bind(bill).bind(menu.branch_item).bind(&menu.name).bind(menu.price_vnd)
        .bind(quantity).bind(total).execute(db).await?;
    Ok(())
}

pub(super) async fn recalculate(
    db: &mut PgConnection,
    branch: Uuid,
    bill: Uuid,
) -> Result<(), ApiError> {
    let amounts = sqlx::query_scalar::<_, i64>("SELECT line_total_vnd FROM bill_items WHERE branch_id=$1 AND bill_id=$2 AND removed_at IS NULL")
        .bind(branch).bind(bill).fetch_all(&mut *db).await?;
    let total = amounts
        .into_iter()
        .try_fold(0_i64, i64::checked_add)
        .ok_or_else(amount_overflow)?;
    sqlx::query(
        "UPDATE bills SET effective_total_vnd=$1,version=version+1 WHERE branch_id=$2 AND id=$3",
    )
    .bind(total)
    .bind(branch)
    .bind(bill)
    .execute(db)
    .await?;
    Ok(())
}
