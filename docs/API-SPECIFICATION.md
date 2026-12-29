# Kiot POS V1 · REST API Specification

**Phase 6 · Hợp đồng đề xuất để duyệt.** [OpenAPI 3.1](OPENAPI.json) mô tả endpoint, tham số, quyền, request và response để React và Rust triển khai cùng hợp đồng. Tài liệu này giải thích các quy tắc nghiệp vụ bổ sung. Đối chiếu [FR/TC](TECHNICAL-REQUIREMENTS.md), [Backend](BACKEND-DESIGN.md), [Frontend](FRONTEND-DESIGN.md) và [Database](DATABASE-DESIGN.md). Bản local triển khai phạm vi M0–M7. [OpenAPI Specification](https://spec.openapis.org/oas/v3.1.1.html).

## 1. Quy ước dùng chung

- Prefix `/api/v1`. JSON dùng `camelCase`; ID nội bộ là UUID. Số bill hệ thống cấp là chuỗi số dùng tra cứu. Tiền VND truyền dưới dạng chuỗi số nguyên, ví dụ `"150000"`; số lượng nguyên liệu là chuỗi thập phân tối đa ba chữ số lẻ. Số phần trên bill và phiên bản dùng số nguyên trong giới hạn JS chính xác.
- Thời điểm truyền theo RFC 3339 có offset. Server trả `businessDate` theo giờ Việt Nam; không suy từ thời điểm frontend nhập dữ liệu. Bill chốt hoặc thực thu lúc 01:30 thuộc ngày kinh doanh trước. Ngoài khung ca không thuộc V1.
- Phiên hết hạn sau 30 phút không có thao tác; request đọc tự động không gia hạn idle. Thiết kế session cookie, CSRF và cơ chế báo hoạt động nằm trong [Security Design](SECURITY-DESIGN.md). Mọi thao tác nghiệp vụ kiểm quyền và phạm vi tại backend.
- `Idempotency-Key` bắt buộc với lệnh ghi nghiệp vụ. Server nhận diện cùng khóa, người dùng, chi nhánh, loại lệnh, đối tượng và nội dung; trả lại kết quả nếu lệnh đã hoàn thành. Nếu cùng khóa khác nội dung, trả `409 IDEMPOTENCY_KEY_REUSED`. Sau lỗi chưa biết kết quả, client giữ khóa cũ. Hợp đồng không nhận diện hai lần thu tay bị nhập thành hai lệnh độc lập.
- Lệnh thay đổi bill đã tồn tại gửi `expectedVersion`. Backend kiểm lại trạng thái và phiên bản trong transaction. Gửi lại lệnh thành công cùng khóa được nhận kết quả đã lưu trước khi kiểm phiên bản của lệnh mới. Client tải bill hiện tại nếu gặp `409 BILL_VERSION_CONFLICT`.
- Danh sách dùng `limit` và `cursor` mờ; mặc định 30, tối đa 100. Ngày lọc `from`/`to` **bao gồm cả hai đầu** và dùng ngày kinh doanh cho doanh thu. Số lượng/khoảng ngày hợp lệ được server kiểm tra.

## 2. Endpoint theo nghiệp vụ

Đường dẫn trong bảng bỏ prefix `/api/v1`. `B` là `/branches/{branchId}`. Các vai trò cấp cao kế thừa trong phạm vi được cấp. Chi tiết schema và HTTP status nằm trong OpenAPI.

| Endpoint | Mục đích và vai trò | Kết quả / FR |
|---|---|---|
| `GET /health` | Kiểm tra sẵn sàng M0, không cần phiên | `200` khi PostgreSQL phản hồi; `503` khi DB không khả dụng |
| `POST /auth/session`, `GET /auth/session`, `DELETE /auth/session` | Đăng nhập, tra phiên hiện tại, đăng xuất | Phiên, role, quyền/ngữ cảnh, token CSRF khi có phiên / FR-01 |
| `POST /auth/session/activity`, `POST /auth/password-change` | Báo hoạt động hoặc đổi mật khẩu của chính mình | Hạn idle mới hoặc kết quả đổi mật khẩu / FR-01 |
| `GET /accounts`, `POST /accounts`, `PATCH /accounts/{accountId}`, `POST /accounts/{accountId}/password-reset` | Chủ quán hoặc quản lý trong phạm vi chi nhánh, theo từng hành động | Tài khoản hoặc mật khẩu tạm ở phản hồi tạo/đặt lại / FR-01 |
| `GET B/shifts`, `POST B/shifts`, `GET B/shift-workers`, `POST B/shifts/{shiftId}/assignments` | Quản lý đúng chi nhánh hoặc Chủ quán đọc ca, tạo ca, tra tài khoản đủ điều kiện và gán hoặc bỏ gán | Ca hoặc kết quả phân ca có audit / FR-01 |
| `GET /branches`, `GET B/tables`, `GET B/menu` | Lấy chi nhánh được cấp, bàn và menu có giá tại chi nhánh; nhân viên trở lên | Danh sách có phạm vi quyền / FR-01–02 |
| `GET B/bills`, `GET B/bills/{billId}` | Tra bill theo số, bàn, trạng thái, ngày. Nhân viên đọc bill đang phục vụ; thu ngân trở lên tra bill đã chốt trong phạm vi được phép | Danh sách hoặc bill và phiên bản / FR-02, FR-05–06 |
| `POST B/bills`, `POST B/bills/{billId}/items`, `PATCH B/bills/{billId}/items/{itemId}` | Mở bill theo bàn, thêm món, sửa số lượng/bỏ món khi bill mở; nhân viên trở lên | Bill hoặc bill cập nhật / FR-02 |
| `GET B/bills/{billId}/preview`, `GET B/bills/{billId}/preview.pdf?version=…` | Xem bill tạm bằng JSON; bấm In mới gọi PDF 80 mm; người có quyền đọc bill | Payload tạm tính hoặc PDF inline / FR-02 |
| `POST B/bills/{billId}/splits` | Thu ngân trở lên tách theo dòng và số lượng, trước thanh toán. Bill gốc phải còn món | Bill gốc cập nhật và bill mới / FR-03 |
| `POST B/bills/{billId}/cash-payment` | Thu ngân trở lên chốt tiền mặt trực tiếp hoặc nhập bù trên chính bill mở; `mode=manual_backfill` yêu cầu `receivedAt` | Bill đã chốt và khoản thu gốc / FR-04–05 |
| `POST B/backfill-bills` | Thu ngân tạo và chốt bill nhập bù nếu trước đó chưa có bill; có giờ thực thu và dữ liệu món | Bill mới có số tự cấp và khoản thu gốc / FR-05 |
| `GET B/bills/{billId}/history`, `POST B/bills/{billId}/adjustments` | Tra lịch sử theo quyền; chỉ quản lý/chủ chỉnh hoặc hủy bill đã chốt, có lý do | Phiên bản bill, chênh lệch và lịch sử / FR-06 |
| `GET B/bills/{billId}/item-events` | Đọc món tặng/lỗi đã ghi trên bill theo quyền đọc bill | Danh sách sự kiện và trạng thái duyệt / FR-07 |
| `POST B/bills/{billId}/items/{itemId}/events` | Nhân viên trở lên ghi món tặng/lỗi trên bill mở | Sự kiện, bill cập nhật / FR-07 |
| `GET B/approvals`, `POST B/gift-events/{eventId}/decision` | Quản lý/chủ đọc danh sách và duyệt hoặc từ chối món tặng | Quyết định; sau chốt, từ chối giữ nguyên tiền của bill / FR-07 |
| `GET B/inventory/balances`, `POST B/inventory/movements` | Thu ngân trở lên xem tồn, ghi nhập/xuất thủ công | Số tồn hoặc biến động đã ghi / FR-08 |
| `POST B/inventory/counts`, `POST B/inventory/count-lines/{lineId}/decision` | Thu ngân ghi đếm; quản lý/chủ duyệt hoặc từ chối chênh lệch | Phiếu hoặc quyết định và tồn sau thao tác / FR-08, FR-10 |
| `GET /reports/revenue`, `GET B/reports/inventory` | Quản lý/chủ lọc doanh thu theo chi nhánh/kỳ và xem nhập–xuất–tồn/món tặng theo chi nhánh | Dữ liệu báo cáo và tổng trong phạm vi / FR-09–10 |

M6 dùng `B/catalog/menu` cho menu chung do Chủ quán cập nhật. Quản lý hoặc Chủ quán đúng chi nhánh cấu hình giá qua `B/catalog/offers/{menuItemId}` và bàn qua `B/catalog/tables`. API trả `409 TABLE_HAS_OPEN_BILLS` khi tắt bàn còn bill mở. Lệnh ghi lưu trước/sau trong audit và dùng khóa gửi lại. Màn hình thêm món gửi `expectedUnitPriceVnd`; lệch giá trả `409 MENU_PRICE_CHANGED`.

Bill nhập bù mới đọc `GET B/backfill-menu?receivedAt=…`. Server kiểm lại tên, giá và trạng thái bán theo giờ thực thu lúc lưu bill. Món thiếu giá lịch sử hoặc không bán lúc đó trả `422 MENU_HISTORY_UNAVAILABLE` khi gửi chốt. Bill đã mở giữ giá trên các dòng đã ghi.

M5 tạo ca theo giờ Việt Nam và áp dụng quyền trong khoảng từ lúc bắt đầu đến trước lúc kết thúc. Gửi lại cùng khóa nhận cùng kết quả; lệnh gán hoặc bỏ gán độc lập khi trạng thái không đổi trả `409 SHIFT_ASSIGNMENT_UNCHANGED`. Endpoint duyệt hỗ trợ lọc riêng món tặng và chênh lệch kho. `GET B/inventory/counts` trả lịch sử theo dòng kiểm, có thể lọc theo trạng thái. Dòng chờ duyệt hiển thị tồn lúc đếm, tồn hiện tại và tồn dự kiến sau duyệt. Endpoint tạo hoặc đặt lại mật khẩu tạm không được client tự gửi lại khi mất phản hồi; người quản trị kiểm tra và chủ động quyết định đặt lại nếu cần.

M7 dùng `GET B/inventory/catalog` để xem danh mục và trạng thái theo dõi. Chủ quán tạo hoặc sửa tên bằng `POST B/inventory/catalog` và `POST B/inventory/catalog/{inventoryItemId}`. Quản lý hoặc Chủ quán bật theo dõi đúng chi nhánh bằng `POST B/inventory/catalog/{inventoryItemId}/tracking`.

`POST B/inventory/counts` lưu cả phiếu trong một giao dịch. Lỗi `409 STOCK_COUNT_PENDING` chặn dòng lệch mới khi mặt hàng còn chờ duyệt tại chi nhánh. Nếu có nhiều dòng chờ từ dữ liệu cũ, duyệt trả `409 STOCK_COUNT_REVIEW_REQUIRED` cho đến khi từ chối các dòng trùng. `GET B/reports/inventory/{inventoryItemId}/movements` trả biến động trong kỳ đã lọc, kèm người ghi, thời gian, lý do và mã phiếu/dòng kiểm nếu có. Dùng `GET B/inventory/counts?stockCountId=…` để mở các dòng của phiếu nguồn trong cùng chi nhánh.

## 3. Quy tắc ghi và đọc cần giữ nhất quán

### Bill, phiên bản và PDF

- Backend đọc tên và giá theo chi nhánh. Sửa số lượng phải dương; bỏ món có action riêng. Nhân viên trở lên có thể gọi `POST B/bills/{billId}/cancel-empty` nếu bill đang mở và hết món; lưu `cancel_empty` trong lịch sử và không ghi khoản thu. Chốt bill có món nhưng tổng 0đ là hợp lệ. Tách kiểm ID dòng, số lượng, bill còn mở và ít nhất một món còn ở bill gốc.
- Nhập bù trên bill cũ dùng endpoint thanh toán của chính bill đó và giữ số bill. Bill mới chỉ dùng `/backfill-bills` khi chưa có bill. Thu ngân phải nhập `receivedAt` cho trường hợp thu tay; `recordedAt` do server tạo. Khi số tiền giấy trong `confirmedTotalVnd` khác tổng server, trả `409 BILL_TOTAL_CHANGED`, hoàn tác lệnh và yêu cầu đối chiếu lại. V1 không có quyền ghi đè để chấp nhận sai lệch.
- Sửa bill đã chốt gửi các thay đổi có kiểu rõ (thêm món, sửa số lượng, bỏ món), hoặc hành động hủy. Server giữ bản trước/sau và tính `differenceVnd`; ngày kinh doanh gốc giữ nguyên. Khoản thu gốc giữ nguyên; không tạo giao dịch hoàn/thu thêm. Đối với các cách sửa chi tiết vượt những thao tác này cần xác nhận trước khi mở rộng hợp đồng.
- Xem bill tạm chỉ gọi JSON. Khi bấm In, frontend mở PDF qua URL có `version`; nếu stale trả `409`. Thành công trả `Content-Type: application/pdf`, `Content-Disposition: inline` với tên tệp phù hợp, `Cache-Control: no-store`. PDF rộng 80 mm, chiều dài theo nội dung; không ghi tệp vào CSDL và không ghi nhận đã in thành công. [RFC 6266](https://www.rfc-editor.org/rfc/rfc6266.html).

### Kho, duyệt và báo cáo

- Lệnh nhập/xuất nhận số lượng dương và hướng `in/out`; server tính delta. Lệnh kiểm đếm nhận số đếm không âm và tồn mà thu ngân đã xem để phát hiện tồn vừa thay đổi trước khi lưu. Nếu khác thì trả `STOCK_BALANCE_CHANGED` và yêu cầu kiểm lại; sau khi phiếu lưu, giữ chênh lệch tại lúc đếm và áp lên tồn tại lúc duyệt.
- Nếu xuất hoặc duyệt sẽ làm tồn âm, trả `409 STOCK_INSUFFICIENT`, giữ nguyên tồn, sổ biến động và quyết định duyệt, báo thu ngân kiểm lại. Khi nhập hoặc xuất sau thời điểm đếm, duyệt chênh lệch hợp lệ vẫn giữ các phát sinh đó. Không tự sinh biến động từ bill, món tặng hoặc món lỗi.
- Khi từ chối món tặng trước chốt, backend khôi phục đơn giá gốc đã lưu, tính lại tổng và tăng phiên bản trong cùng transaction. Thu ngân tải bản mới và xác nhận lại tổng. Từ chối sau chốt chỉ ghi quyết định/lý do.
- Doanh thu nhóm theo ngày kinh doanh và giờ chốt nghiệp vụ; ghép `businessDate` với `hour` cho nhóm giờ để phân biệt ca qua nửa đêm. Chủ quán không truyền `branchId` thì xem tổng hợp; quản lý không truyền `branchId` thì chỉ xem phạm vi được cấp. Có truyền `branchId` thì bắt buộc đối chiếu quyền. Báo cáo kho đọc số mở kỳ, nhập, xuất, điều chỉnh, số đóng kỳ và món tặng kèm trạng thái duyệt trong phạm vi.

## 4. Lỗi chuẩn hóa

Dùng `application/problem+json`, gồm `type`, `title`, `status`, `detail`, và các trường mở rộng `code`, `requestId`, `errors` (lỗi từng trường khi phù hợp). `detail` hiển thị được cho người dùng; client rẽ nhánh theo `code`. Không trả dữ liệu bản ghi ngoài phạm vi, truy vấn SQL hoặc bí mật. [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html).

| Status | `code` tiêu biểu | Hành vi frontend |
|---|---|---|
| 400 | `INVALID_REQUEST` | Báo cấu trúc dữ liệu/thiếu tham số, giữ form. |
| 401 / 403 | `AUTH_REQUIRED`, `SESSION_EXPIRED`, `INVALID_CREDENTIALS`, `PASSWORD_CHANGE_REQUIRED`, `ACTION_FORBIDDEN`, `CSRF_INVALID` | Đăng nhập lại, đổi mật khẩu hoặc báo thiếu quyền. |
| 404 | `RESOURCE_NOT_FOUND` | Không tiết lộ đối tượng ngoài phạm vi. |
| 409 | `BILL_VERSION_CONFLICT`, `BILL_ALREADY_PAID`, `BILL_ALREADY_OPEN`, `BILL_TOTAL_CHANGED`, `IDEMPOTENCY_KEY_REUSED` | Tải lại bill và xác nhận lại, hoặc kiểm tra kết quả lệnh đã gửi. |
| 409 | `STOCK_INSUFFICIENT`, `STOCK_BALANCE_CHANGED`, `DECISION_ALREADY_RECORDED` | Kiểm lại tồn hoặc làm mới trạng thái duyệt. |
| 422 | `INVALID_BUSINESS_INPUT`, `SPLIT_WOULD_EMPTY_BILL`, `RECEIVED_AT_REQUIRED` | Gắn lỗi vào điều kiện/ô nhập cụ thể. |
| 429 | `LOGIN_RATE_LIMITED` | Chờ rồi mới thử đăng nhập lại. |
| 500 / 503 | `INTERNAL_ERROR`, `TEMPORARILY_UNAVAILABLE` | Hiện mã theo dõi, kiểm tra trạng thái và dùng cùng khóa nếu gửi lại. |

## 5. Nghiệm thu hợp đồng

- So khớp FR-01–FR-10 với các operation ID và request/response trong [OpenAPI](OPENAPI.json). API thực tế phải kiểm đúng quyền, phiên bản, kiểu dữ liệu và lỗi hợp đồng.
- Bổ sung kiểm thử hợp đồng cho cùng menu ở hai chi nhánh có giá khác, nhập bù vào bill cũ không tạo bill mới, bill tạm chỉ tạo PDF khi gọi endpoint in, và xuất/duyệt gây tồn âm bị từ chối nguyên thao tác.
- Tài liệu Phase 6 dùng để duyệt hợp đồng; kiểm thử API, kiểm thử tạo PDF và kiểm thử tranh chấp thực tế sẽ chạy sau khi triển khai.
