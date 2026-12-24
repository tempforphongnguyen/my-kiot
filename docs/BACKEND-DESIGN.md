# Kiot POS V1 · Rust Backend Design

**Phase 3 · Thiết kế đề xuất.** Stack đã duyệt: Axum, Tokio, SQLx và PostgreSQL, chạy bằng Docker Compose trên máy tính local. Thiết kế dựa trên [yêu cầu nghiệp vụ](Kiot-POS-V1-Handoff.md), [ma trận FR/TC](TECHNICAL-REQUIREMENTS.md) và [kiến trúc](ARCHITECTURE.md). Các quyết định bổ sung về ghi đồng thời và gửi lại nằm trong [ADR-010 và ADR-011](ADR.md).

## 1. Cấu trúc và trách nhiệm

Đề xuất một ứng dụng Rust với các module chức năng. Tên thư mục dưới đây mô tả cách tổ chức khi triển khai.

| Khu vực | Trách nhiệm |
|---|---|
| `bootstrap`, `config` | Nạp và xác thực cấu hình; khởi tạo pool SQLx, router Axum, các dịch vụ và logging; dừng có kiểm soát. |
| `http` | Ghép router, middleware xác thực phiên, ID theo dõi request, kiểm soát kích thước request, chuyển lỗi sang HTTP. |
| `identity`, `operations` | Tài khoản, phiên, vai trò, phạm vi chi nhánh, phân ca, bàn và menu. |
| `sales` | Bill, dòng món, tách, thanh toán tiền mặt, nhập bù, phiên bản bill, điều chỉnh, món tặng và món lỗi. |
| `inventory` | Nhập/xuất, tồn ghi nhận, số đếm, chênh lệch, phê duyệt điều chỉnh. |
| `reporting`, `audit` | Báo cáo doanh thu/kho/món tặng trong phạm vi được cấp; API ghi dấu vết và tra cứu theo quyền. |
| `migrations`, `seeds` | Migration có thứ tự; dữ liệu mẫu local: hai chi nhánh, bốn vai trò, bàn, menu và tồn đầu kỳ. |

Trong mỗi module, **route** ánh xạ endpoint; **handler** đọc DTO và gọi use case; **application service** kiểm quyền, điều phối nghiệp vụ và transaction; **domain model** kiểm tra quy tắc trạng thái và tính tiền; **repository SQLx** đọc/ghi có lọc chi nhánh và sử dụng transaction được truyền vào. DTO tới API tách khỏi kiểu dữ liệu lưu trong bảng. Một use case ghi sở hữu transaction; các repository và hàm audit tham gia cùng transaction. SQLx hỗ trợ commit/rollback trực tiếp. [SQLx Transaction](https://docs.rs/sqlx/latest/sqlx/struct.Transaction.html).

### Quyền và kiểm tra đầu vào

- Middleware chuyển phiên hợp lệ thành ID người dùng. Mỗi use case kiểm tra vai trò, chi nhánh và phân ca/quan hệ được cấp đối với bản ghi thực tế; query giới hạn bằng phạm vi đó. Mã chi nhánh từ frontend phục vụ chọn ngữ cảnh, không chứng minh quyền. Quản lý nhìn theo chi nhánh được cấp; chủ quán nhìn phạm vi của chuỗi. Các action chưa chốt quyền mặc định bị từ chối. [OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).
- Handler kiểm tra định dạng, trường bắt buộc và độ dài. Application/domain kiểm phiên bản, trạng thái và liên kết bàn–bill–chi nhánh. Backend tự tính tổng bằng số nguyên VND có kiểm tra tràn; số lượng phải hợp lệ, đơn giá lấy từ dữ liệu đã lưu hoặc nguồn giá hợp lệ cho lệnh. Bill lưu giá tại thời điểm giao dịch. Giá trị frontend hiển thị dùng để đối chiếu bản người dùng đang xem.
- Đề xuất phiên server-side và cookie cùng origin theo ADR-006. Chính sách mật khẩu, chống CSRF, hết hạn và thu hồi phiên chi tiết thuộc Phase 7. Dữ liệu demo chỉ dùng trên máy local.

## 2. Ghi đồng thời và gửi lại yêu cầu

**Transaction** là nhóm thay đổi được lưu cùng nhau hoặc cùng hoàn tác. **Phiên bản bill** là số tăng sau mỗi thay đổi ảnh hưởng đến bill đang phục vụ. **Idempotency** cho phép máy khách gửi lại cùng một lệnh khi mất phản hồi và nhận lại kết quả đã ghi.

**Đề xuất triển khai:** Dùng transaction ngắn với `Read Committed`, khóa hàng rõ ràng và ràng buộc CSDL. Khóa là điểm kiểm soát ghi, còn phiên bản bảo vệ quyết định của người đang nhìn bản cũ. Thống nhất thứ tự khóa `bàn → bill` cho thao tác tác động vòng đời bàn, rồi khóa nhiều bill theo thứ tự ID nếu cần. Mọi đường ghi dòng món phải khóa bill tương ứng trước khi ghi. Luồng chỉnh số tồn dùng khóa phiếu và bản ghi tồn, với thứ tự khóa mặt hàng nhất quán. Cần kiểm chứng bằng các test hai kết nối PostgreSQL độc lập. [PostgreSQL Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [Explicit Locking](https://www.postgresql.org/docs/current/explicit-locking.html).

| Use case | Trình tự ghi đề xuất | Kiểm thử |
|---|---|---|
| Mở bill / thêm món | Khi mở, khóa bàn và kiểm tra không có bill mở hiện hữu; đường tách có quyền tạo thêm bill. Khi thêm món, khóa bill, kiểm trạng thái mở và phiên bản, ghi món rồi tăng phiên bản. | FR-02; TC-02, TC-14; bổ sung hai phiên cùng mở bàn. |
| Tách bill | Khóa bàn/bill gốc; kiểm quyền thu ngân, trạng thái và phiên bản; kiểm bill gốc còn ít nhất một món sau tách; tính lại tổng từ dòng món; cấp bill con và chuyển số lượng trong một transaction. Bill mới cùng bàn và liên kết gốc. | FR-03; TC-03–04, AT-02. |
| Chốt tiền mặt | Khóa bàn/bill; tính tổng từ bill đã khóa; kiểm trạng thái và phiên bản; ghi một khoản thu gốc, chốt bill, cập nhật vòng đời bàn và ghi audit. Ràng buộc CSDL bảo vệ một khoản thu gốc trên mỗi bill. | FR-04; TC-05, TC-14. |
| Nhập bù | Xác minh quyền thu ngân và giờ thực thu. Nếu có bill mở, khóa và chốt chính bill đó, giữ số bill. Nếu chưa có bill, cấp số mới và tạo bill cùng khoản thu trong một transaction. Lưu giờ nhập riêng với giờ thực thu. | FR-05; TC-06–07, AT-03–04. |
| Sửa/hủy bill đã chốt | Khóa bill, xác minh quyền quản lý/chủ và phiên bản; lưu bản trước/sau, chênh lệch có dấu và lý do; cập nhật giá trị doanh thu hiệu lực trên ngày gốc. Khoản thu tiền mặt ban đầu vẫn tra cứu được. | FR-06; TC-08–09, AT-05. |
| Duyệt món tặng | Khóa bill và đọc trạng thái khi ghi quyết định. Từ chối trước chốt khôi phục giá gốc đã lưu, tính lại tổng và tăng phiên bản để thu ngân xác nhận lại. Từ chối sau chốt chỉ lưu quyết định, lý do, thời điểm và người duyệt; giữ nguyên tiền và doanh thu. | FR-07; TC-10, AT-06. |
| Duyệt điều chỉnh kho | Lưu tồn tại lúc đếm và số đếm để tính chênh lệch. Khóa phiếu và bản ghi tồn, kiểm phiếu chưa áp, áp chênh lệch lên tồn hiện tại, đánh dấu đã áp và ghi audit. Ví dụ 28 → đếm 27 → nhập 10 → duyệt −1 → 37. | FR-08; TC-11–12, AT-07. |

Nếu thêm món thắng trước, chốt bằng phiên bản cũ bị từ chối và thu ngân thấy tổng mới sau khi tải lại. Nếu chốt thắng trước, yêu cầu thêm món gặp trạng thái đã chốt. Khi hai thu ngân chốt cùng bill, một giao dịch thành công; phiên còn lại nhận kết quả đã chốt hoặc xung đột theo khóa lệnh và phiên bản.

### Thứ tự xử lý idempotency

1. Frontend tạo khóa cho một lần người dùng xác nhận thao tác ghi, giữ khóa khi chưa rõ kết quả. Backend xác thực và kiểm quyền hiện tại trước khi trả kết quả cũ hoặc ghi dữ liệu.
2. Với lệnh chốt, nhập bù, tách, sửa/hủy và duyệt điều chỉnh, khóa có phạm vi người dùng, chi nhánh và loại thao tác. Lưu nhận diện bản ghi đích và dữ liệu lệnh chuẩn hóa để nhận biết khóa bị dùng với nội dung khác. Cùng khóa và cùng lệnh đã thành công thì trả lại kết quả đã lưu. Cùng khóa nhưng nội dung khác trả xung đột.
3. Xử lý bản ghi idempotency và thay đổi nghiệp vụ trong cùng transaction. Dùng ràng buộc duy nhất để hai request cùng khóa chỉ có một bên thực hiện. Kết quả thành công được lưu trước commit. Nếu có lỗi trước commit, toàn bộ thay đổi hoàn tác. Các request đồng thời xử lý cùng khóa theo một thứ tự khóa nhất quán từ đầu use case.
4. Khi mất mạng hoặc timeout, frontend kiểm tra kết quả rồi gửi lại **cùng khóa** nếu cần. Khi người dùng đã xem dữ liệu mới và quyết định một lệnh khác, dùng khóa mới. Mã và thời gian lưu khóa được chốt trong Phase 5–6.

Số bill do hệ thống cấp phải có ràng buộc duy nhất. Hai lần tạo bill nhập bù độc lập vẫn có thể cùng mô tả một lần thu thủ công. Với bill đã tồn tại, thao tác nhập bù chốt chính bill đó và áp dụng ràng buộc một khoản thu gốc trên mỗi bill.

## 3. Ngày kinh doanh và báo cáo

Lưu thời điểm có múi giờ/điểm thời gian tuyệt đối và diễn giải theo giờ Việt Nam cùng một quy tắc dùng chung. Bill thường lấy giờ chốt; bill nhập bù lấy giờ thực thu. Bill lúc 01:30 thuộc ngày kinh doanh hôm trước. Lưu ngày kinh doanh gốc khi chốt để lần sửa/hủy sau không dịch doanh thu sang ngày chỉnh sửa. Báo cáo đọc giá trị hiệu lực đã commit theo phạm vi và nhóm giờ/ngày/tháng. Giá trị doanh thu điều chỉnh phản ánh bill; V1 chỉ ghi chênh lệch và lý do, không lập giao dịch hoàn hoặc thu tiền thêm. Kiểm thử gồm ranh giới tháng/năm và khoản thu lúc 01:30 được nhập bù sáng hôm sau.

## 4. Lỗi, logging và audit

| HTTP đề xuất | Mã ổn định | Phản hồi cho client |
|---|---|---|
| 400 / 422 | `INVALID_REQUEST` / `INVALID_BUSINESS_INPUT` | Hiển thị lỗi định dạng hoặc lỗi theo trường. Giữ dữ liệu form để sửa. |
| 401 / 403 | `AUTH_REQUIRED` / `ACTION_FORBIDDEN` | Đăng nhập lại hoặc báo vai trò không được thực hiện. |
| 404 | `RESOURCE_NOT_FOUND` | Với tài nguyên ngoài phạm vi đọc, dùng cùng phản hồi như tài nguyên không tồn tại. |
| 409 | `BILL_VERSION_CONFLICT`, `BILL_ALREADY_PAID`, `IDEMPOTENCY_KEY_REUSED` | Tải lại bill, xem giao dịch đã chốt hoặc sửa lỗi ở lệnh gửi lại. |
| 503 / 500 | `TEMPORARILY_UNAVAILABLE` / `INTERNAL_ERROR` | Hiển thị mã theo dõi; với giao dịch chưa xác nhận, kiểm tra kết quả và giữ khóa gửi lại. Không trả truy vấn SQL hoặc chi tiết nội bộ. |

**Log kỹ thuật** ghi request ID, nhóm thao tác, độ trễ và kết quả, phục vụ chẩn đoán. **Audit nghiệp vụ** ghi đối tượng, chi nhánh, người thực hiện, thời điểm và tham chiếu trước/sau khi cần, trong cùng transaction với thao tác làm thay đổi nghiệp vụ. Theo dõi thất bại xác thực, từ chối quyền và xung đột bất thường trong log; không ghi mật khẩu, cookie, token hay toàn bộ payload. Lịch sử bill hỗ trợ xem từng phiên bản và lý do, độc lập với log vận hành. [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

## 5. Cấu hình, migration và kiểm thử local

- Cấu hình gồm địa chỉ nghe trên localhost, URL DB nội bộ, giới hạn pool/timeout, tham số phiên và mức log. Thiếu cấu hình bắt buộc thì báo lỗi khi khởi động. Tách cấu hình chạy thử khỏi môi trường dùng dữ liệu thật.
- Đề xuất một bước migration riêng khi khởi động stack local; migrations có thứ tự, còn dữ liệu demo có lệnh seed riêng và có thể chạy lại mà không ghi trùng. Phase 5 chốt cấu trúc bảng, khóa, chỉ mục và chiến lược nâng cấp.
- Chạy unit test cho tính tiền, ngày kinh doanh và chuyển trạng thái; integration test trên PostgreSQL để thử rollback và tranh chấp thật; HTTP test về phạm vi chi nhánh và trạng thái lỗi. Thử hai phiên trên cùng máy với dữ liệu hai chi nhánh và bốn vai trò. Bản duyệt kiểm tra giao diện kích thước điện thoại bằng trình duyệt, không yêu cầu thiết bị LAN.

## 6. Điểm nghiệp vụ cần chốt

- Chi tiết bảo toàn tham chiếu tặng/duyệt nếu tách một phần dòng món tặng.

Các điểm này không ngăn thiết kế frontend cho các luồng đã được xác nhận. Thiết kế và ca kiểm thử trong tài liệu chưa được triển khai hoặc chạy.
