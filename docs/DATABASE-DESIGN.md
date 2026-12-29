# Kiot POS V1 · PostgreSQL Database Design

**M2 đã triển khai:** Migration `0003_sales_exceptions.sql` thêm sự kiện món và quyết định tặng. Dòng món tặng và các phần tách giữ cùng `gift_event_id`; quyết định duyệt chỉ có một bản ghi. Khi từ chối, phần còn mở về giá gốc; phần đã chốt giữ số tiền đã chốt. Migration cũng ghi nhận phạm vi chi nhánh từ ca mẫu đã có để quản trị được tài khoản M0. Quyền bán vẫn cần ca hợp lệ.

**Phase 5 · Thiết kế để duyệt.** PostgreSQL và SQLx đã được xác nhận. Tài liệu này mô tả mô hình logic, bảng, kiểu dữ liệu, khóa và transaction; chưa có migration thực thi. Nguồn: [nghiệp vụ](Kiot-POS-V1-Handoff.md), [ma trận FR/TC](TECHNICAL-REQUIREMENTS.md), [backend](BACKEND-DESIGN.md) và [frontend](FRONTEND-DESIGN.md).

## 1. Mô hình khái niệm và lựa chọn V1

- **Vận hành:** Một đơn vị kinh doanh có nhiều chi nhánh. Tài khoản có một trong bốn vai trò. Phân ca dành cho nhân viên/thu ngân; quyền nhiều chi nhánh của quản lý được cấp riêng. Quyền nghiệp vụ có thể được định nghĩa tập trung trong backend ở V1. Chỉ cần bảng `role_permissions` nếu có yêu cầu chỉnh quyền động.
- **Bán hàng:** Bill mở thực hiện chức năng ghi món. Dòng món lưu tên và đơn giá tại thời điểm bán. Tách tạo bill con trên cùng bàn. Bill gốc còn ít nhất một món. Nhập bù chốt chính bill mở nếu có; nếu chưa có thì tạo bill mới. Mỗi bill có tối đa một khoản thu tiền mặt gốc. Sửa/hủy giữ phiên bản và giá trị báo cáo hiệu lực riêng với khoản thực thu đã ghi.
- **Kho:** Chi nhánh có mặt hàng, số tồn, sổ biến động thủ công và phiếu kiểm. Lưu số tồn tại lúc đếm và số đếm thực tế. Duyệt áp chênh lệch lên tồn hiện tại, không ghi đè bằng số đếm cũ. Duyệt món tặng và duyệt kho có quy tắc riêng.
- **Bill tạm/PDF:** Màn hình lấy dữ liệu bill đã lưu. Bấm In mới tạo và mở PDF khổ rộng 80 mm; đề xuất tạo theo yêu cầu từ phiên bản bill và không lưu tệp trong PostgreSQL. Nếu bill đã đổi phiên bản, yêu cầu tải lại trước khi xuất.

### ERD · Quan hệ chính

```mermaid
erDiagram
    roles ||--o{ users : assigns
    users ||--o{ user_branch_access : receives
    branches ||--o{ user_branch_access : scopes
    branches ||--o{ shifts : schedules
    users ||--o{ shift_assignments : works
    shifts ||--o{ shift_assignments : includes
    branches ||--o{ dining_tables : contains
    branches ||--o{ branch_menu_items : offers
    menu_items ||--o{ branch_menu_items : configures
    dining_tables o|--o{ bills : serves
    bills o|--o{ bills : split_parent
    bills ||--o{ bill_items : contains
    branch_menu_items ||--o{ bill_items : captured_from
    bills ||--o| payments : original_collection
    bills ||--o{ bill_history : revisions
    bill_items ||--o{ item_events : annotated_by
    item_events ||--o| gift_decisions : reviewed_by
    branches ||--o{ stock_balances : holds
    inventory_items ||--o{ stock_balances : tracked_as
    stock_balances ||--o{ inventory_transactions : changes
    branches ||--o{ stock_counts : counted_at
    stock_counts ||--|{ stock_count_lines : includes
    stock_balances ||--o{ stock_count_lines : compared_against
    stock_count_lines ||--o| stock_adjustment_decisions : reviewed_by
    stock_adjustment_decisions o|--o| inventory_transactions : posts
```

Phiên đăng nhập, idempotency và audit là dữ liệu hỗ trợ, được định nghĩa bên dưới để sơ đồ nghiệp vụ dễ đọc.

## 2. Quy ước kiểu dữ liệu và khóa

| Nhóm | Kiểu và quy tắc đề xuất |
|---|---|
| ID kỹ thuật | `uuid` cho định danh nội bộ. `bill_no bigint` cấp từ sequence toàn hệ thống, có `UNIQUE`. Số bill dùng tra cứu; có thể có khoảng trống, không dùng để suy ra số bill bán hoặc thứ tự theo chi nhánh. |
| Tiền | `bigint` theo đồng VND cho giá, tổng, số tiền thu và chênh lệch. Giá và tổng không âm; chênh lệch có dấu. Rust kiểm tra tràn số khi tính tổng. API sẽ quy định cách biểu diễn để JavaScript không làm mất độ chính xác ở Phase 6. PostgreSQL phân biệt số nguyên/chính xác và kiểu dấu phẩy động. [Numeric Types](https://www.postgresql.org/docs/current/datatype-numeric.html). |
| Số lượng | `integer` dương cho số phần bán/tách; `numeric(18,3)` là đề xuất cho tồn và nguyên liệu, giữ chính xác đến phần lẻ. Chai/lon chỉ nhận số nguyên theo đơn vị mặt hàng; áp kiểm tra nghiệp vụ và xem xét ràng buộc theo đơn vị tại pha migration. |
| Thời điểm | `timestamptz` cho thời điểm phát sinh và ghi nhận; `date` cho `business_date`. Backend chuyển sang `Asia/Ho_Chi_Minh` trước khi gán ngày và nhóm giờ. PostgreSQL lưu một thời điểm tuyệt đối cho `timestamptz`; múi giờ nghiệp vụ được giữ ở cấu hình riêng. [Date/Time Types](https://www.postgresql.org/docs/current/datatype-datetime.html). |
| Trạng thái, phiên bản và chi nhánh | Mã trạng thái dạng `text` giới hạn bằng `CHECK` hoặc danh mục theo tính ổn định. `version bigint` tăng khi sửa bill. Bản ghi giao dịch dùng `branch_id NOT NULL`; FK ghép `(branch_id, id)` khi tham chiếu đến đối tượng cùng chi nhánh. |

`PK` là khóa chính; `FK` là khóa ngoại; `UQ` là duy nhất. Các cột mặc định `NOT NULL` trừ khi được mô tả là có thể trống. Cột `id` trong bảng có ID riêng mặc định là `uuid`. Bảng cha công bố `UQ(branch_id,id)` khi được tham chiếu bằng FK ghép. `CHECK` dùng cho quy tắc một dòng; dùng FK/UQ hoặc transaction cho quy tắc cần đối chiếu nhiều dòng. [PostgreSQL Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html).

## 3. Data dictionary và bảng vật lý đề xuất

### 3.1 Danh mục, quyền và phân ca · FR-01–02

| Bảng | Cột chính | Ràng buộc và ý nghĩa |
|---|---|---|
| `branches` | `id`, `code text`, `name text`, `timezone text`, `active boolean` | PK `id`; UQ `code`; V1 dùng giờ Việt Nam. |
| `roles` | `code text`, `name text` | PK `code`; seed `staff`, `cashier`, `manager`, `owner`. |
| `users` | `id`, `login_name text`, `display_name text`, `password_hash text`, `role_code text`, `active boolean`, `must_change_password boolean` | PK `id`; UQ tên đăng nhập theo quy tắc chuẩn hóa; FK `role_code`. Bật cờ khi cấp mật khẩu tạm, gỡ sau khi đổi thành công; không lưu mật khẩu thô. |
| `user_branch_access` | `user_id`, `branch_id` | PK ghép; hai FK. Dùng cho quản lý theo phạm vi được cấp. Quyền chủ quán lấy theo vai trò trong chuỗi hiện tại. |
| `shifts` | `id`, `branch_id`, `business_date date`, `starts_at`, `ends_at` | PK, FK chi nhánh, `CHECK ends_at > starts_at`; thời điểm ca có thể qua nửa đêm. |
| `shift_assignments` | `branch_id`, `shift_id`, `user_id` | PK `(shift_id,user_id)`; FK ghép tới ca, FK người dùng; kiểm tra phân ca còn hiệu lực ở máy chủ. |
| `sessions` | `id`, `user_id`, `token_digest`, `created_at`, `last_activity_at`, `revoked_at?` | PK, FK người dùng, UQ định danh tra phiên. Backend hết hạn sau 30 phút từ `last_activity_at`; không áp thời hạn tuyệt đối. |
| `dining_tables` | `id`, `branch_id`, `code text`, `display_name text`, `active boolean` | PK, FK chi nhánh, UQ `(branch_id,code)`; tình trạng phục vụ được truy từ bill còn mở. |
| `menu_items` | `id`, `code text`, `name text`, `active boolean` | PK, UQ mã món. Danh mục dùng chung; giá theo chi nhánh. |
| `branch_menu_items` | `id`, `branch_id`, `menu_item_id`, `price_vnd bigint`, `active boolean` | PK và FK; UQ `(branch_id,menu_item_id)`; `price_vnd >= 0`. |

M6 dùng bảng `menu_item_versions` và `branch_menu_versions` để lưu tên, giá và trạng thái bán có mốc hiệu lực. Migration 5 ghi nhận cấu hình có sẵn ở thời điểm nâng cấp. Seed sạch có lịch sử giả lập riêng để chạy bộ ca local. Thay đổi cấu hình ghi phiên bản và audit cùng transaction. Dòng bill giữ bản chụp tên và giá.

### 3.2 Bill, tiền mặt, món tặng và lịch sử · FR-02–07, FR-09

| Bảng | Cột chính | Ràng buộc và ý nghĩa |
|---|---|---|
| `bills` | `id`, `branch_id`, `table_id?`, `parent_bill_id?`, `bill_no bigint`, `status text`, `version bigint`, `guest_arrived_at?`, `opened_at`, `closed_at?`, `business_date?`, `effective_total_vnd bigint`, `created_by` | PK, UQ `bill_no`; FK ghép tới bàn và bill gốc; bill con phải cùng bàn và chi nhánh; `open/paid/cancelled`; bill đã chốt giữ `closed_at` và `business_date`; nguồn/giờ nhập bù lấy từ `payments`. Nhập bù không được gán bừa vào bàn hiện tại. |
| `bill_items` | `id`, `branch_id`, `bill_id`, `branch_menu_item_id`, `source_bill_item_id?`, `item_name_snapshot text`, `unit_price_vnd bigint`, `quantity integer`, `is_gift boolean`, `line_total_vnd bigint`, `removed_at?` | FK ghép cùng chi nhánh; giá và số lượng hợp lệ. Món tặng có `line_total_vnd=0`. Nếu chỉ tặng một phần số lượng, tách thành hai dòng giá thường/tặng. Dòng bị bỏ được loại khỏi tổng nhưng vẫn có thể tham chiếu audit. |
| `payments` | `id`, `branch_id`, `bill_id`, `amount_vnd bigint`, `collection_mode text`, `received_at`, `recorded_at`, `recorded_by` | FK ghép tới bill; UQ `bill_id`; chỉ khoản thu gốc bằng tiền mặt; `collection_mode` phân biệt `online_recorded` (chốt trực tiếp trong app) và `manual_backfill`. Bill nhập bù dùng `received_at` làm `closed_at` nghiệp vụ. Bill chỉnh giá không đổi `amount_vnd` của khoản đã nhận. |
| `bill_history` | `id`, `branch_id`, `bill_id`, `version bigint`, `action text`, `before_snapshot jsonb?`, `after_snapshot jsonb`, `difference_vnd bigint`, `reason text?`, `acted_by`, `acted_at` | FK ghép; UQ `(bill_id,version)` cho các phiên bản được lưu. Có ảnh chụp khi chốt và khi sửa/hủy; lý do bắt buộc đối với sửa/hủy. Snapshot gồm status, dòng món, tổng và ngày gốc; ghi thêm, giữ bản đã lưu. |
| `item_events` | `id`, `branch_id`, `bill_item_id`, `source_event_id?`, `type text`, `reason_code text`, `note text?`, `resolution text?`, `affected_quantity integer`, `created_at`, `created_by` | FK ghép tới dòng và sự kiện gốc khi tách; tặng hoặc món lỗi; lưu số lượng và cách làm lại/thay thế nếu có. Món lỗi không tự làm mất giá trị bill hoặc đổi tồn. |
| `gift_decisions` | `id`, `branch_id`, `item_event_id`, `decision text`, `reason text?`, `decided_at`, `decided_by` | FK ghép; UQ `item_event_id`; một quyết định cuối cho mỗi sự kiện tặng là phương án đơn giản đề xuất. Chờ duyệt khi chưa có quyết định. Từ chối sau chốt giữ nguyên bill; ghi lý do. Khi tách, truy lại sự kiện nguồn để giữ dấu vết duyệt, không nhân đôi số lượng tặng trong báo cáo. |

`online_recorded` chỉ nói về cách ghi nhận trong ứng dụng, không phải thanh toán online. Định nghĩa trong API có thể dùng tên dễ hiểu hơn như `direct` và `manual_backfill`.

### 3.3 Kho và duyệt kho · FR-08, FR-10

| Bảng | Cột chính | Ràng buộc và ý nghĩa |
|---|---|---|
| `inventory_items` | `id`, `code text`, `name text`, `unit text`, `allows_fraction boolean`, `active boolean` | PK, UQ mã; một đơn vị cơ sở cho mỗi mặt hàng trong V1. |
| `stock_balances` | `branch_id`, `inventory_item_id`, `on_hand numeric(18,3)`, `updated_at` | PK ghép; FK tới chi nhánh và mặt hàng; `CHECK on_hand >= 0`. Nếu xuất hoặc duyệt điều chỉnh làm tồn âm, transaction không ghi biến động và trả lỗi để thu ngân kiểm lại. Dư đầu kỳ ghi qua một phiếu mở sổ. |
| `inventory_transactions` | `id`, `branch_id`, `inventory_item_id`, `kind text`, `delta numeric(18,3)`, `recorded_at`, `recorded_by`, `reason text?`, `adjustment_decision_id?` | FK ghép tới `stock_balances`; nhập tăng, xuất giảm, điều chỉnh có dấu; UQ quyết định duyệt đối với dòng điều chỉnh có nguồn duyệt. Dòng sổ chỉ ghi thêm. |
| `stock_counts` | `id`, `branch_id`, `counted_at`, `business_date date`, `counted_by`, `created_at timestamptz` | PK, FK chi nhánh và người đếm; ngày kinh doanh không suy từ giờ duyệt. |
| `stock_count_lines` | `id`, `branch_id`, `stock_count_id`, `inventory_item_id`, `book_qty numeric(18,3)`, `counted_qty numeric(18,3)`, `variance numeric(18,3)`, `reason text?` | FK ghép; UQ `(stock_count_id,inventory_item_id)`; `counted_qty >= 0`; `variance = counted_qty − book_qty`; lý do bắt buộc khi lệch. Dòng không lệch không tạo biến động. |
| `stock_adjustment_decisions` | `id`, `branch_id`, `line_id`, `inventory_item_id`, `decision text`, `decided_by`, `decided_at`, `reason text?` | FK ghép; UQ từng dòng đếm. Duyệt thì tạo đúng một biến động kho cùng transaction; từ chối giữ số tồn. |

Có thể nhập hoặc xuất giữa lúc đếm và duyệt. Mỗi dòng kiểm được quyết định một lần. M7 khóa hàng tồn theo cặp chi nhánh và mặt hàng trước khi ghi phiếu hoặc quyết định. Phiếu nhiều dòng nằm trong một transaction; khóa theo thứ tự mã định danh để tránh đợi vòng. Với cùng cặp, dòng lệch mới chỉ được lưu khi không còn dòng chờ; dòng khớp tồn vẫn được phép ghi. Migration 6 thêm chỉ mục tra cứu và giữ dữ liệu cũ. Nếu đã có nhiều dòng chờ, Quản lý hoặc Chủ quán ghi quyết định từ chối có lý do cho các dòng trùng trước khi duyệt dòng còn lại. Đơn vị và quy tắc số lẻ giữ theo cấu hình lúc tạo mặt hàng; bật theo dõi tạo hàng tồn 0 riêng cho chi nhánh.

### 3.4 Idempotency và audit · NFR-01–03

| Bảng | Cột chính | Ràng buộc và ý nghĩa |
|---|---|---|
| `idempotency_records` | `branch_id`, `actor_id`, `operation text`, `request_key text`, `request_fingerprint text`, `resource_id?`, `response_summary jsonb?`, `created_at`, `expires_at?` | PK ghép theo phạm vi và khóa request. Giữ kết quả tối thiểu cần để trả lại khi chạy cùng lệnh. Đọc lại kết quả theo quyền hiện tại. Thời gian giữ còn mở. |
| `audit_logs` | `id`, `branch_id?`, `actor_id?`, `action text`, `entity_type text`, `entity_id?`, `request_id?`, `recorded_at`, `details jsonb` | Audit ghi thêm. `branch_id` có thể trống cho sự kiện toàn hệ thống; lọc quyền khi tra cứu. Tham chiếu đa loại chỉ phục vụ audit, dữ liệu nghiệp vụ dùng FK có kiểu rõ ràng. Không lưu mật khẩu, token hay request thô. |

## 4. Chỉ mục và truy vấn

| Truy vấn/hành vi | Chỉ mục hoặc bảo vệ đề xuất |
|---|---|
| Mở bàn và tra bill đang phục vụ | Chỉ mục partial `bills(branch_id,table_id)` cho `status='open'`, cho phép nhiều bill khi đã tách. Kiểm quy tắc mặc định một bill mở bằng khóa hàng bàn và transaction. |
| Tra bill và doanh thu | UQ `bill_no`; chỉ mục `bills(branch_id,business_date,closed_at)` hướng tới kỳ báo cáo, có thể partial cho bill hiệu lực. Giờ biểu đồ lấy từ `closed_at` theo giờ Việt Nam, với `business_date` đã lưu. |
| Ghi và tìm lịch sử | Hỗ trợ FK và các truy vấn theo `bill_id`, bản ghi tách, version và thời điểm; tận dụng chỉ mục tạo từ PK/UQ trước khi thêm chỉ mục trùng. |
| Kho và duyệt | PK số tồn theo chi nhánh/mặt hàng; chỉ mục `inventory_transactions(branch_id,inventory_item_id,recorded_at)`, `stock_counts(branch_id,business_date)`, các FK phía dòng đếm và các khóa tra quyết định. |
| Quyền, phiên và audit | Chỉ mục `shift_assignments(user_id,shift_id)`, quyền truy cập trực tiếp theo người dùng, `sessions(last_activity_at)` khi có dọn dẹp, và `audit_logs(branch_id,recorded_at)`. Đối chiếu truy vấn trước khi thêm chỉ mục. |

Chỉ mục partial giúp tập trung vào các dòng thỏa điều kiện; predicate cần khớp cách truy vấn thực tế. [PostgreSQL Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html).

## 5. Transaction, dữ liệu suốt vòng đời và migration

| Tình huống | Dữ liệu commit cùng nhau |
|---|---|
| Chốt hoặc nhập bù | Giữ số bill nếu có bill mở, ghi khoản thu gốc, cập nhật trạng thái và ngày kinh doanh, lưu lịch sử và khóa chống gửi trùng. Tạo bill mới trong cùng transaction khi chưa có bill. |
| Tách bill | Khóa bàn/bill, chuyển dòng hoặc số lượng, giữ nguồn tặng nếu có, tính lại tổng hai bill, đảm bảo bill gốc còn món và giữ trạng thái bàn. |
| Sửa/hủy | Sau chốt, giữ khoản thu gốc, ghi snapshot trước/sau và chênh lệch, cập nhật giá trị hiệu lực. Hủy sau chốt đưa giá trị hiệu lực về 0 và giữ ngày chốt gốc. Hủy bill mở trống lưu `cancel_empty` trong lịch sử, giữ `closed_at` và `business_date` trống, không sinh bản ghi thanh toán. |
| Kho | Ghi biến động và cập nhật số tồn trong cùng transaction. Khi duyệt, áp chênh lệch lưu từ lúc đếm lên tồn hiện tại. Duyệt lại cùng dòng không sinh biến động thứ hai. |

- **Vòng đời:** Ngưng sử dụng tài khoản, món, bàn và mặt hàng bằng cờ trạng thái. Giữ bill đã chốt, lịch sử, biến động kho và quyết định duyệt. FK lịch sử dùng hướng hạn chế xóa. Phiên hết hạn và bản ghi idempotency có chính sách dọn riêng; thời hạn phải phù hợp với cửa sổ retry và yêu cầu sao lưu đã chốt sau.
- **Migration đề xuất:** (1) chi nhánh, identity, ca, bàn/menu; (2) bill, thanh toán, lịch sử; (3) idempotency/audit; (4) món tặng/duyệt; (5) kho/kiểm đếm; (6) chỉ mục và báo cáo theo luồng thực tế. Dữ liệu thử nạp tách riêng. Với thiết kế bill đầu tiên, migration phải tạo đủ ràng buộc cần cho use case chốt trước khi nghiệp vụ đó được nghiệm thu.
- **Kiểm thử DB:** Chạy trên PostgreSQL độc lập; kiểm FK chéo chi nhánh, phiên bản ghi đồng thời, tiền VND, tách toàn bộ bị chặn, nhập bù trên bill cũ, mở bill tạm không tạo PDF, ranh giới 01:30, hủy/sửa giữ lịch sử, và duyệt thiếu 1 lon trên tồn hiện tại 38 ra 37. Kiểm tổng tồn từ sổ biến động trùng với bảng số tồn. Ca nghiệp vụ tham chiếu TC-01–14 và AT-01–09.

**Đã xác nhận:** menu dùng chung và giá có thể khác theo chi nhánh; không cho tồn âm; bấm In mở PDF 80 mm. Mô hình và chỉ mục trong Phase 5 là đề xuất; chưa có migration hoặc kết quả kiểm thử thực thi.
