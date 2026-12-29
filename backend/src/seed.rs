use crate::accounts::password_hash;
use sqlx::PgPool;
use std::{collections::BTreeMap, error::Error, fs};
use uuid::Uuid;

const USERS: [(u128, &str, &str, &str); 4] = [
    (101, "nhanvien.demo", "Nhân viên mẫu", "staff"),
    (102, "thungan.demo", "Thu ngân mẫu", "cashier"),
    (103, "quanly.demo", "Quản lý mẫu", "manager"),
    (104, "chuquan.demo", "Chủ quán mẫu", "owner"),
];

pub(crate) async fn run(
    db: &PgPool,
    credentials_path: &str,
) -> Result<(), Box<dyn Error + Send + Sync>> {
    let passwords: BTreeMap<String, String> =
        serde_json::from_str(&fs::read_to_string(credentials_path)?)?;
    if passwords.len() != USERS.len()
        || USERS
            .iter()
            .any(|(_, name, _, _)| passwords.get(*name).is_none_or(|s| s.len() < 15))
    {
        return Err("invalid local demo account configuration".into());
    }
    let id = Uuid::from_u128;
    let mut tx = db.begin().await?;
    for (branch, code, name) in [(1, "A", "Chi nhánh mẫu A"), (2, "B", "Chi nhánh mẫu B")] {
        sqlx::query(
            "INSERT INTO branches (id,code,name) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING",
        )
        .bind(id(branch))
        .bind(code)
        .bind(name)
        .execute(&mut *tx)
        .await?;
    }
    for (user, login, name, role) in USERS {
        if !sqlx::query_scalar::<_, bool>("SELECT EXISTS(SELECT 1 FROM users WHERE id=$1)")
            .bind(id(user))
            .fetch_one(&mut *tx)
            .await?
        {
            let hash = password_hash(&passwords[login])?;
            sqlx::query("INSERT INTO users (id,login_name,display_name,password_hash,role_code) VALUES($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING")
                .bind(id(user)).bind(login).bind(name).bind(hash).bind(role).execute(&mut *tx).await?;
            if role != "owner" {
                sqlx::query("INSERT INTO user_branch_access(user_id,branch_id) VALUES($1,$2) ON CONFLICT DO NOTHING")
                    .bind(id(user)).bind(id(1)).execute(&mut *tx).await?;
            }
        }
    }
    // This synthetic shift enables local review at any time the demo is explicitly seeded.
    sqlx::query("INSERT INTO shifts (id,branch_id,business_date,starts_at,ends_at)
        VALUES($1,$2,(now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,now()-interval '5 minutes',now()+interval '16 hours')
        ON CONFLICT (id) DO UPDATE SET business_date=excluded.business_date,starts_at=excluded.starts_at,ends_at=excluded.ends_at
        WHERE shifts.ends_at <= now()")
        .bind(id(201)).bind(id(1)).execute(&mut *tx).await?;
    for user in [101, 102] {
        sqlx::query("INSERT INTO shift_assignments VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(id(1))
            .bind(id(201))
            .bind(id(user))
            .execute(&mut *tx)
            .await?;
    }
    for (table, branch, code) in [(301, 1, "A1"), (302, 2, "B1")] {
        sqlx::query("INSERT INTO dining_tables (id,branch_id,code,display_name) VALUES($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING")
            .bind(id(table)).bind(id(branch)).bind(code).bind(format!("Bàn {code}")).execute(&mut *tx).await?;
    }
    // Only newly inserted demo rows get synthetic historical prices for repeatable local fixtures.
    for (item, code, name) in [
        (401, "CAFE-SUA", "Cà phê sữa"),
        (402, "NUOC-LON", "Nước lon"),
    ] {
        sqlx::query("WITH added AS (
            INSERT INTO menu_items (id,code,name) VALUES($1,$2,$3) ON CONFLICT (id) DO NOTHING RETURNING id,name,active
        ) INSERT INTO menu_item_versions(menu_item_id,effective_at,name,active)
          SELECT id,'2000-01-01T00:00:00Z',name,active FROM added")
            .bind(id(item)).bind(code).bind(name).execute(&mut *tx).await?;
    }
    for (row, branch, item, price) in [
        (501, 1, 401, 40000_i64),
        (502, 2, 401, 45000),
        (503, 1, 402, 25000),
        (504, 2, 402, 25000),
    ] {
        sqlx::query("WITH added AS (
            INSERT INTO branch_menu_items (id,branch_id,menu_item_id,price_vnd) VALUES($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING
            RETURNING branch_id,id,price_vnd,active
        ) INSERT INTO branch_menu_versions(branch_id,branch_menu_item_id,effective_at,price_vnd,active)
          SELECT branch_id,id,'2000-01-01T00:00:00Z',price_vnd,active FROM added")
            .bind(id(row)).bind(id(branch)).bind(id(item)).bind(price).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT INTO inventory_items (id,code,name,unit) VALUES($1,'NUOC-LON','Nước lon','lon') ON CONFLICT (id) DO NOTHING")
        .bind(id(601)).execute(&mut *tx).await?;
    for (branch, initial, movement) in [(1, 28, 701), (2, 20, 702)] {
        let inserted = sqlx::query("INSERT INTO stock_balances (branch_id,inventory_item_id,on_hand) VALUES($1,$2,$3) ON CONFLICT DO NOTHING")
            .bind(id(branch)).bind(id(601)).bind(initial).execute(&mut *tx).await?;
        if inserted.rows_affected() == 1 {
            sqlx::query("INSERT INTO inventory_transactions (id,branch_id,inventory_item_id,kind,delta,recorded_by,reason) VALUES($1,$2,$3,'opening',$4,$5,'Tồn đầu mẫu M0')")
                .bind(id(movement)).bind(id(branch)).bind(id(601)).bind(initial).bind(id(104)).execute(&mut *tx).await?;
        }
    }
    sqlx::query(
        "INSERT INTO inventory_items (id,code,name,unit,allows_fraction)
        VALUES($1,'CAFE-HAT','Cà phê hạt','kg',true) ON CONFLICT (id) DO NOTHING",
    )
    .bind(id(602))
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "INSERT INTO stock_balances (branch_id,inventory_item_id,on_hand)
        SELECT id,$1,0 FROM branches WHERE id IN ($2,$3) ON CONFLICT DO NOTHING",
    )
    .bind(id(602))
    .bind(id(1))
    .bind(id(2))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    println!("Local demo data ready: two branches and four demo logins.");
    Ok(())
}
