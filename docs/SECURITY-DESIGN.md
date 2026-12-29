# Kiot POS V1 · Security Design

**M2 đã triển khai:** Tạo/khóa/đặt lại mật khẩu của Quản lý áp dụng cho Nhân viên/Thu ngân có toàn bộ chi nhánh được cấp nằm trong phạm vi phụ trách. Chỉ Chủ quán được mở khóa và thay đổi vai trò/phạm vi. Thao tác khóa, đặt lại và đổi quyền thu hồi phiên hiện có. Mật khẩu tạm chỉ trả trong phản hồi có `Cache-Control: no-store`, chỉ lưu dạng băm và không đưa vào nhật ký. Tài khoản mới vẫn cần phân ca trước khi bán hàng.

**Phase 7 · Chính sách đã xác nhận.** Nguồn: [yêu cầu V1](Kiot-POS-V1-Handoff.md), [Backend](BACKEND-DESIGN.md), [Database](DATABASE-DESIGN.md), [hợp đồng API](API-SPECIFICATION.md). Đã xác nhận phiên 30 phút không thao tác, quản trị tài khoản theo chi nhánh, cấp mật khẩu tạm và chặn chốt nhập bù nếu số tiền giấy khác tổng server. Các kiểm soát chưa được triển khai hoặc kiểm thử.

## 1. Ranh giới tin cậy và nguyên tắc

- Trình duyệt hiển thị và gửi yêu cầu. Backend xác định người dùng, vai trò, chi nhánh, phân ca và trạng thái bản ghi trước khi trả dữ liệu hoặc ghi thay đổi. PostgreSQL bổ sung ràng buộc khóa, vai trò DB và transaction; quyền UI chỉ hỗ trợ điều hướng.
- Bản duyệt dùng tài khoản và dữ liệu mẫu, cổng app mở trên `localhost`, DB nằm trong mạng Compose. Truy cập từ xa với dữ liệu thật cần HTTPS, cấu hình cookie phù hợp, quản lý secrets và kiểm thử phục hồi. Dữ liệu nhạy cảm gồm thông tin tài khoản, phiên, số liệu bán hàng, lịch sử tiền và dữ liệu tồn.
- QR, email reset bên ngoài, VNPAY và nhà cung cấp cloud chưa thuộc phạm vi đợt local. Tài khoản mới hoặc được đặt lại nhận mật khẩu tạm và phải đổi ở lần đăng nhập đầu tiên.

## 2. Authentication và quản lý phiên

Đề xuất phiên lưu trên server, định danh phiên trong cookie `HttpOnly`, `SameSite=Lax`, không đặt `Domain` rộng. Bật `Secure` khi chạy HTTPS; môi trường local HTTP dùng cấu hình riêng và dữ liệu mẫu. Đổi định danh phiên khi đăng nhập hoặc sau thay đổi mức quyền cần tạo phiên mới. Đăng xuất, khóa tài khoản, đổi/đặt lại mật khẩu và thay đổi quyền sẽ thu hồi phiên liên quan. Mật khẩu và token không xuất hiện trong response, log hoặc cache UI. [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

### Sau 30 phút không thao tác

| Bước | Thiết kế đề xuất |
|---|---|
| Nhận diện thao tác | Khi tab đang hiển thị, di chuột, bấm chuột, thao tác bàn phím hoặc cảm ứng được tính là hoạt động. UI gộp tín hiệu và chỉ gửi khi có thao tác, tránh gửi mỗi lần rê chuột. Truy vấn tự làm mới, polling, tab ẩn hoặc một request định kỳ do frontend khởi tạo không tự gia hạn phiên. |
| Ghi nhận tại server | Endpoint báo hoạt động dùng phiên còn hợp lệ và CSRF. Server dùng thời gian của mình, cập nhật `last_activity_at` có giới hạn tần suất và trả `idleExpiresAt`. Hoạt động đến sau thời hạn không hồi sinh phiên. Không dùng đồng hồ trình duyệt để quyết định quyền. |
| Đạt ngưỡng | Khi đủ 30 phút không có hoạt động được server ghi nhận, API trả `401 SESSION_EXPIRED` và UI yêu cầu đăng nhập lại. Nếu mất kết nối, UI có thể khóa theo hạn cuối đã biết; khi kết nối lại, kết quả của server có hiệu lực. |
| Sau đăng nhập lại | Tải lại bill và quyền theo phiên mới. Nếu trước đó có lệnh chốt không rõ kết quả, kiểm tra bill hoặc kết quả lệnh trước rồi mới cho thực hiện tiếp. Không tự ghi lại thao tác. |

Backend chỉ áp giới hạn **30 phút không thao tác**. Các tab cùng phiên dùng chung mốc hoạt động trên server. Đăng xuất hoặc thu hồi phiên được đồng bộ sang các tab còn lại khi ứng dụng nhận sự kiện hoặc thực hiện request tiếp theo.

### Mật khẩu và đăng nhập

- Đề xuất băm mật khẩu bằng Argon2id qua thư viện Rust đã được duy trì; tham số chọn theo hướng dẫn OWASP và đo thời gian trên máy chạy ứng dụng. Hỗ trợ passphrase và cho phép trình quản lý mật khẩu tự điền. Dùng thông báo lỗi đăng nhập chung, giới hạn tốc độ thử theo tài khoản và nguồn, và ghi nhận thất bại bất thường để kiểm tra. [OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html), [OWASP Authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html).
- Tài khoản được cấp hoặc đặt lại dùng mật khẩu tạm và phải đổi sau lần đăng nhập đầu tiên. Trong thời gian chờ đổi, phiên chỉ được phép đọc trạng thái phiên cần thiết để mở form, đổi mật khẩu và đăng xuất. Đề xuất xác nhận lại mật khẩu của người quản trị trước thao tác nhạy cảm. Mật khẩu tạm chỉ hiển thị một lần cho người cấp; nhật ký không lưu mật khẩu.

## 3. Authorization, chi nhánh và quản trị tài khoản

| Đối tượng | Quyền đã chốt cho nghiệp vụ | Đề xuất quản trị tài khoản |
|---|---|---|
| Nhân viên | Ghi/thêm/sửa số lượng/bỏ món khi bill mở, đánh dấu tặng/lỗi, xem và in tạm; trong chi nhánh được phân ca. | Đổi mật khẩu cá nhân. |
| Thu ngân | Kế thừa quyền nhân viên; tách trước chốt, chốt tiền mặt, nhập bù và ghi kho tại chi nhánh được phân ca. | Đổi mật khẩu cá nhân. |
| Quản lý | Kế thừa nghiệp vụ trong chi nhánh được cấp; sửa/hủy bill đã chốt, duyệt kho/món tặng, xem báo cáo. | Tạo, khóa và đặt lại mật khẩu cho tài khoản Nhân viên/Thu ngân trong chi nhánh mình phụ trách. |
| Chủ quán | Quyền nghiệp vụ trên các chi nhánh, xem tổng hợp. | Tạo, xem, sửa vai trò/phạm vi, khóa/mở khóa và đặt lại mật khẩu. Giữ ít nhất một chủ quán đang hoạt động. |

- Kiểm từng đối tượng với chi nhánh, ca và quan hệ cấp quyền. Cùng vai trò chưa đủ để thao tác trên tài khoản, bill hay PDF của chi nhánh khác. Kiểm cả quyền trên endpoint liệt kê, tìm kiếm, tải bản in, phê duyệt và lịch sử. [OWASP Authorization](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).
- Tạo, khóa và đặt lại của quản lý chỉ áp dụng cho **Nhân viên và Thu ngân** thuộc phạm vi chi nhánh mình phụ trách. Đề xuất kiểm toàn bộ phạm vi tài khoản đích đối với khóa/đặt lại vì các thao tác này ảnh hưởng mọi phiên của tài khoản. Chủ quán xử lý tài khoản có phạm vi ngoài quyền của quản lý. Quyền cấp và quyền bán hàng được kiểm riêng ở server.
- Màn hình tài khoản hiển thị tên đăng nhập, tên hiển thị, vai trò, phạm vi và trạng thái. Chọn khóa hoặc ngưng dùng để giữ liên kết đến lịch sử bill và audit. M5 có chức năng Phân ca riêng. Quản lý được tạo ca và gán hoặc bỏ gán tại chi nhánh phụ trách; Chủ quán có quyền trong toàn chuỗi. Để gán, người dùng phải là Nhân viên hoặc Thu ngân đang hoạt động và có quyền chi nhánh. Gán chi nhánh không tự tạo ca đang hoạt động.

### Phần API dự kiến bổ sung

| Thao tác đề xuất | Điều kiện |
|---|---|
| `POST /api/v1/auth/session/activity` | Phiên hợp lệ, CSRF đúng. Server cập nhật thời gian thao tác và trả `idleExpiresAt`; xử lý lặp ở cùng cửa sổ mà không cần khóa nghiệp vụ. |
| `POST /api/v1/auth/password-change` | Người dùng đổi mật khẩu của mình; cho phép phiên chỉ-đổi-mật-khẩu nếu đang dùng thông tin cấp tạm. |
| `GET /api/v1/accounts`, `POST /api/v1/accounts` | Liệt kê theo phạm vi và tạo tài khoản theo quyền đã xác nhận. |
| `PATCH /api/v1/accounts/{accountId}`, `POST /api/v1/accounts/{accountId}/password-reset` | Sửa vai trò/phạm vi/trạng thái hoặc đặt lại mật khẩu với tái xác thực khi cần; audit và thu hồi phiên bị ảnh hưởng. |

Hợp đồng Phase 6 được bổ sung trong OpenAPI bằng endpoint tài khoản, đổi mật khẩu, báo hoạt động và hết phiên. Mã `SESSION_EXPIRED` dành cho phiên quá 30 phút không thao tác. Tài khoản cần đổi mật khẩu nhận `PASSWORD_CHANGE_REQUIRED` khi gọi nghiệp vụ.

## 4. Phòng ngừa rủi ro ở API và dữ liệu

| Rủi ro | Kiểm soát | Nghiệm thu đề xuất |
|---|---|---|
| Truy cập trái quyền hoặc chéo chi nhánh | Kiểm quyền server theo vai trò và đối tượng; truy vấn có phạm vi và FK ghép cho quan hệ chi nhánh. Từ chối theo mặc định. | Tài khoản A không đọc/ghi bill, PDF, tồn, lịch sử và báo cáo B. Thử quản lý cấp quyền ngoài vùng. |
| Giả mạo yêu cầu liên trang (CSRF) | Cùng origin; kiểm Origin cho đăng nhập và phương thức thay đổi, token CSRF qua `X-CSRF-Token` cho lệnh có phiên, cookie theo ADR. GET chỉ đọc. | Lệnh ghi thiếu/sai CSRF bị từ chối, thao tác hợp lệ từ app được xử lý. [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html). |
| SQL injection và XSS | SQLx dùng tham số ràng buộc; tên cột sắp xếp được chọn từ danh sách cho phép. Ghi chú dùng văn bản thuần, render escaped trong web/PDF. Đề xuất CSP và chặn nhúng ứng dụng ở môi trường thật. | Dữ liệu nhập dạng chuỗi đặc biệt được lưu/hiển thị như văn bản; không tác động cấu trúc truy vấn hoặc màn hình. |
| Chiếm phiên ở quầy và thử mật khẩu hàng loạt | Timeout 30 phút hiệu lực tại server, thu hồi phiên, giới hạn tốc độ và phòng truy đoán tài khoản. | Mở ứng dụng nhưng chỉ polling trong 30 phút thì phải đăng nhập lại; thao tác người dùng trước ngưỡng cập nhật hạn; tài khoản khóa mất quyền dùng phiên cũ. |
| Ghi trùng, sai tiền và tồn âm | Transaction, khóa gửi lại, kiểm phiên bản. Nhập bù chỉ chốt nếu số tiền giấy trùng tổng server. Nếu lệch, trả `409 BILL_TOTAL_CHANGED` và không phát sinh tiền/bill đã chốt. Chặn thao tác kho làm tồn âm. | Chốt lặp một lần, nhập số giấy sai không ghi thu, tồn âm bị từ chối toàn bộ. |
| Lộ bí mật và mất dữ liệu | Secrets từ môi trường được kiểm soát, không đưa vào Git/ảnh container/log. DB runtime dùng quyền tối thiểu, quyền migration riêng khi triển khai thực tế. Sao lưu và thử phục hồi trước pilot có dữ liệu thật. | Kiểm cấu hình và log; phục hồi thử vào DB tách biệt và đối chiếu bill, lịch sử, kho và doanh thu. |

## 5. Audit, backup và phụ thuộc

- Nhật ký bảo mật ghi đăng nhập thất bại, thu hồi phiên, thay đổi vai trò/chi nhánh, khóa và đặt lại mật khẩu. Audit nghiệp vụ ghi chốt/sửa/hủy bill, quyết định món tặng, kho và phê duyệt. Nhật ký ghi ai, action, đối tượng, phạm vi, thời điểm và request ID; dữ liệu chỉnh sửa quan trọng có bản trước/sau theo hợp đồng đã chốt. Quyền đọc audit giới hạn theo chi nhánh và loại dữ liệu. [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).
- Vòng đời dữ liệu dùng hai chế độ. Bản local có thể tạo lại dữ liệu mẫu; Docker volume là lưu trữ, không phải bản sao phục hồi. Khi thử sao lưu, dump vào nơi được cấp quyền và phục hồi sang DB riêng để kiểm chéo. Trước cloud, chốt người nhận cảnh báo, lịch sao lưu, mức mất dữ liệu tối đa chấp nhận được và thời gian khôi phục. [PostgreSQL SQL Dump](https://www.postgresql.org/docs/current/backup-dump.html).
- Giữ lockfile cho Rust và frontend; kiểm tra cảnh báo phụ thuộc trong quá trình build và trước phát hành. Chỉ chọn thư viện sau khi kiểm tính tương thích. Tiếp tục kiểm các bộ phận đọc PDF/render bill và auth khi nâng cấp.

**Điều kiện triển khai:** kiểm thử phân quyền quản trị tài khoản, buộc đổi mật khẩu tạm, thu hồi phiên và timeout 30 phút theo các trường hợp trên. Môi trường local chưa mở truy cập mạng và chưa dùng dữ liệu thật. Các luồng thiết kế nằm trong [System Behavior](SYSTEM-BEHAVIOR.md).
