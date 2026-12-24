# Kiot POS V1 · Testing Strategy

**Phase 9 · Chiến lược kiểm thử và tiêu chí nghiệm thu.** Nguồn: [Handoff V1](Kiot-POS-V1-Handoff.md), [RTM](TECHNICAL-REQUIREMENTS.md), [System Behavior](SYSTEM-BEHAVIOR.md), [OpenAPI](OPENAPI.json) và [Security Design](SECURITY-DESIGN.md). Mã `TC` là ca nguồn, `AT` là ca bổ sung trong RTM. `T9` là ca cần thêm ở Phase 9. Đây là kế hoạch; chưa có kết quả chạy test.

## 1. Lớp kiểm thử và công cụ đề xuất

| Lớp | Nội dung | Công cụ / tiêu chí |
|---|---|---|
| Unit · Rust và React | Tính tiền VND, kiểu số lượng, chuyển trạng thái bill, quy tắc ngày kinh doanh, quyền thuần theo vai trò/phạm vi, cách ánh xạ lỗi vào UI. | `cargo test` và Vitest theo ADR. Test deterministically, dùng đồng hồ giả cho ngày nghiệp vụ/timeout, không chờ thật 30 phút. |
| Integration · PostgreSQL | Chạy migrations trên DB thử riêng, kiểm FK chéo chi nhánh, UQ khoản thu/idempotency, transaction hủy/tách/chốt/duyệt, lịch sử và truy vấn báo cáo. | PostgreSQL thật qua Compose. Mỗi ca có fixture riêng và xác minh dữ liệu sau commit/rollback. |
| API contract | Kiểm path, method, mã HTTP, cookie/CSRF, request/response, kiểu chuỗi tiền, PDF inline, lỗi `application/problem+json`. | Kiểm theo `OPENAPI.json`; xác minh ca âm có mã lỗi ổn định và không thay đổi bản ghi. |
| E2E · trình duyệt | Bàn → món → bill tạm → tiền mặt → báo cáo; duyệt kho và tài khoản; hai phiên dùng cùng bill. | Playwright đề xuất với hai browser context độc lập trên một máy; mô phỏng kích thước hẹp và lỗi mạng, không yêu cầu điện thoại/máy in trong đợt local. |
| Security và phân quyền | Quyền vai trò/chi nhánh, quản trị tài khoản cấp thấp, đổi mật khẩu tạm, timeout, thu hồi phiên, dữ liệu nhạy cảm trong log, đầu vào hiển thị như văn bản. | Kịch bản có tài khoản và dữ liệu mẫu; kiểm từ HTTP, UI và trạng thái dữ liệu. Không xem việc ẩn nút là bằng chứng phân quyền. |
| Concurrency và phục hồi | Hai thu ngân cùng chốt, add-item giao nhau chốt, gửi lại sau khi commit nhưng mất phản hồi, duyệt hai lần và đua từ chối món tặng với chốt. | Hai kết nối DB riêng và rào đồng bộ kiểm soát trình tự; thử cả hai thứ tự thắng, không dùng chỉ một lịch chạy ngẫu nhiên. |
| UAT · duyệt nghiệp vụ | Chủ quán chạy một ca mẫu, đối chiếu luồng bàn, bill/tiền, kho và quyền. Chụp kết quả hoặc ghi bằng chứng theo mã ca. | Checklist thao tác thủ công kèm các phép tính mong đợi ghi bên dưới. |

## 2. Môi trường và dữ liệu chuẩn

- **Local:** Docker Compose trên một máy tính; nghiệm thu bằng Chrome. Tách DB app duyệt với DB integration; migrations giống nhau, seed lại theo bộ ca. Không dùng dữ liệu quán hoặc mật khẩu thật. Dùng các hồ sơ hoặc phiên Chrome riêng để thử nhiều người dùng.
- **Chi nhánh A và B:** Cùng món `Cà phê sữa` giá lần lượt 40.000đ và 45.000đ; có bàn A1/B1, món `Nước lon` 25.000đ ở A. Bản duyệt seed đúng bốn tài khoản, mỗi vai trò một tài khoản. Quản lý mẫu chỉ có A, Chủ quán xem tổng hợp. Kịch bản cần hai danh tính thu ngân dùng fixture tạm ở DB integration hoặc tài khoản do người duyệt chủ động tạo trên màn hình tài khoản.
- **Giờ nghiệp vụ:** Dùng múi giờ Việt Nam. Bill thu lúc 01:30 ngày 01 tháng 6 thuộc ngày kinh doanh 31 tháng 5, kể cả nhập bù lúc 09:00 ngày 01 tháng 6. Ngày ghi nhận và ngày kinh doanh phải khác nhau đúng như fixture.
- **Kho:** Tồn 28 lon, đếm 27, nhập thêm 10, sau khi duyệt −1 tồn 37. Một ca riêng có tồn 2 và yêu cầu xuất 3, hoặc duyệt điều chỉnh −3, phải bị chặn mà không đổi tồn/sổ kho.
- **Tiền và lịch sử:** Bill 200.000đ sửa thành 150.000đ vào hôm sau. Khoản thu gốc vẫn 200.000đ, lịch sử ghi −50.000đ và lý do, doanh thu ngày chốt gốc còn 150.000đ. Các ca dùng dữ liệu tách biệt để không làm nhiễu tổng báo cáo.

## 3. Ma trận kiểm thử theo FR và kịch bản nguồn

| Phạm vi | Ca tham chiếu | Bằng chứng chính |
|---|---|---|
| FR-01 · Tài khoản, chi nhánh, vai trò | TC-01, TC-12, AT-01, T9-06–08 | HTTP từ chối chéo chi nhánh; quyền tự duyệt được ghi đúng vai trò; phiên lỗi không truy cập được dữ liệu. |
| FR-02 · Bàn, món, bill tạm | TC-02, TC-14, T9-01, T9-09–10 | Giá theo chi nhánh; thao tác màn hình; bill trống hủy có lịch sử; chỉ nút In gọi PDF 80 mm. |
| FR-03 · Tách | TC-03, TC-04, AT-02, T9-04 | Tiền và số lượng bảo toàn; quyền tách; bill gốc còn món; bàn vẫn mở khi còn bill con. |
| FR-04 · Tiền mặt | TC-05, TC-14, AT-03, T9-03 | Một khoản thu hiệu lực; bill 0đ hợp lệ; phiên bản stale bị chặn. |
| FR-05 · Nhập bù | TC-06, TC-07, AT-03–04, T9-05 | Giữ số bill cũ; bill mới khi chưa có; hai mốc giờ; lệch tiền giấy không chốt. |
| FR-06 · Sửa/hủy sau chốt | TC-08, TC-09, AT-05 | Lưu trước/sau, lý do và giá trị hiệu lực; tài khoản sai vai trò bị chặn. |
| FR-07 · Tặng, lỗi và duyệt | TC-10, AT-06, T9-02, T9-04 | Cả hai nhánh từ chối trước/sau; bill/phiên bản và báo cáo nhất quán; không sinh xuất kho. |
| FR-08 · Kho và điều chỉnh | TC-11–12, AT-07, T9-11 | Số đếm riêng; duyệt một lần; phát sinh giữa đếm và duyệt được giữ; chặn tồn âm. |
| FR-09 · Doanh thu | TC-06, TC-08–09, TC-13, AT-08, T9-03 | Ngày kinh doanh Việt Nam, tháng/năm qua nửa đêm, hủy điều chỉnh đúng kỳ, bill 0đ không làm tăng tổng. |
| FR-10 · Kho và đối chiếu | TC-10–11, AT-09, T9-11 | Đối chiếu sổ kho, tồn và quyết định duyệt theo chi nhánh. |

### Ca cần bổ sung sau Phase 8

| ID | Given / When | Then |
|---|---|---|
| T9-01 | Nhân viên bỏ món cuối rồi hủy bill đang mở; lặp ca với bàn còn bill tách mở. | Lưu lịch sử `cancel_empty`, không có khoản thu. Bàn trống nếu không còn bill mở, giữ đang phục vụ nếu còn bill khác. API từ chối hủy khi bill chưa trống hoặc đã thanh toán. |
| T9-02 | Món giá gốc 40.000đ được tặng, thu ngân đang xem tổng 0đ; quản lý từ chối trước chốt. Lặp ca với từ chối sau chốt. | Trước chốt: dùng đúng giá gốc đã lưu, tổng 40.000đ, tăng phiên bản và từ chối lệnh chốt cũ; thu ngân xác nhận lại. Sau chốt: tổng giữ nguyên 0đ, chỉ ghi quyết định/lý do. |
| T9-03 | Thu ngân chốt bill có món và tổng 0đ do tặng; gửi lại cùng khóa. | Bill sang đã chốt, có một khoản thu 0đ, giữ lịch sử, doanh thu tăng 0đ và bàn trống nếu không còn bill mở. |
| T9-04 | Hai lệnh cùng bill: một bên từ chối tặng, bên kia tách hoặc chốt; lần lượt làm từng bên thắng trước. | Chỉ trạng thái phù hợp được commit. Dòng món tặng có thể truy dấu vết qua tách mà không đếm trùng số lượng; số tiền chốt phản ánh phiên bản đã xác nhận. |
| T9-05 | Bill giấy 150.000đ, tổng server 160.000đ; thử trên bill mở cũ và luồng bill nhập bù mới. | `409 BILL_TOTAL_CHANGED`; không chốt, không có khoản thu, không tăng doanh thu. Bill cũ giữ trạng thái và số; không phát sinh bill đã chốt mới. |
| T9-06 | Quản lý A tạo, khóa và đặt lại mật khẩu thu ngân A; thử các thao tác tương tự trên B hoặc tài khoản quản lý. | Tác vụ A đúng quyền thành công, tác vụ ngoài phạm vi bị từ chối; khóa/reset thu hồi phiên; audit lưu hành động nhưng không có mật khẩu tạm. |
| T9-07 | Đăng nhập bằng mật khẩu tạm, thử đọc bill rồi đổi mật khẩu. | Chỉ cho đọc trạng thái phiên cần thiết, đổi mật khẩu hoặc đăng xuất; từ chối tài nguyên nghiệp vụ cho đến khi đổi. Mật khẩu tạm hết hiệu lực sau đổi. |
| T9-08 | 29:59 không thao tác, sau đó tới 30:00 chỉ có polling; lặp ca có tương tác trước ngưỡng. | Tại 30:00 phiên cũ bị từ chối; polling không gia hạn. Thao tác hợp lệ trước hạn cập nhật hạn mới. Không có timeout tuyệt đối riêng khi vẫn có hoạt động. |
| T9-09 | Nhân viên mở bill tạm rồi bấm In; thử lại sau khi người khác thay đổi bill. | Xem tạm không tạo PDF. Bấm In mở PDF có bề rộng xấp xỉ 226,77 pt (80 mm), tên món/số lượng/tổng đúng. Phiên bản cũ được yêu cầu làm mới; kiểm tra inline PDF bằng header và trình xem. |
| T9-10 | Cùng một món được gọi ở A và B; sau đó thay đổi giá hiện tại của A. | Bill A/B dùng giá tương ứng. Dòng đã ghi giữ đơn giá chụp ban đầu. Thay đổi giá không tự làm đổi bill cũ. |
| T9-11 | Xuất 3 lon khi còn 2 hoặc duyệt một chênh lệch làm tồn âm. | `409 STOCK_INSUFFICIENT`; số tồn, sổ biến động và trạng thái duyệt không bị ghi sai; giao diện báo kiểm lại. |

## 4. Trình tự chạy và tiêu chí mở cổng

1. **Mỗi thay đổi module:** Kiểm tra định dạng/lint, unit, integration và API liên quan; kiểm migration tương thích dữ liệu test đã có khi đổi schema.
2. **Trước duyệt tính năng:** Chạy lại luồng bán đầu cuối trên dữ liệu hai chi nhánh, các test tiền/kho/chi nhánh và các ca E2E bị ảnh hưởng. Chạy test đồng thời bằng thứ tự kiểm soát, ghi cấu hình và số lần thực hiện.
3. **Trước mốc duyệt bán hàng:** Chạy trên Chrome với bốn tài khoản mẫu. Duyệt một lượt chọn bàn → nhập món → bill tạm → tách → chốt, rồi hai tình huống nhập bù (bill mở và chưa có bill). Rà soát PDF 80 mm trực tiếp trong trình xem. Trước bàn giao đầy đủ, chạy TC-01–14, AT-01–09 và T9 đã chốt, gồm chốt 0đ, chỉnh bill, kho, báo cáo và quản trị tài khoản.
4. **Trước môi trường có dữ liệu thật:** Kiểm tra HTTPS, sao lưu/phục hồi và thiết bị thực. Chính sách lưu giữ, mức gián đoạn chấp nhận được và mục tiêu tải cần xác nhận trước cổng này. Mô phỏng màn hình hẹp trên máy tính là bằng chứng cho local, không thay cho nghiệm thu điện thoại/máy in thật.

| Phân loại lỗi | Ví dụ | Điều kiện duyệt |
|---|---|---|
| Chặn phát hành | Sai tiền, hai khoản thu, chéo quyền, mất lịch sử, tồn âm, sai ngày kinh doanh, phiên hết hạn vẫn thao tác | Tất cả phải sửa và chạy lại ca liên quan trước bàn giao. |
| Chặn nghiệm thu theo phạm vi | In sai khổ/nội dung, thao tác hợp lệ không thực hiện được, thiếu lịch sử truy vết của một luồng | Sửa trước khi duyệt luồng liên quan. Nếu bỏ phạm vi thì cần chủ quán xác nhận bằng tài liệu. |
| Có thể ghi nhận để sau | Lỗi trình bày nhỏ không ảnh hưởng thao tác hoặc độ chính xác | Ghi rõ ảnh hưởng, người phụ trách và kế hoạch xử lý. |

## 5. Definition of Done · Một module được coi là xong khi

- Yêu cầu liên quan có ID và ca nghiệm thu liên kết; thiết kế, API và schema cùng một hành vi.
- Ca chuẩn, lỗi, quyền và concurrency liên quan đã chạy, có bằng chứng và kết quả. Lỗi nghiêm trọng không còn mở; những phần ngoài phạm vi được đánh dấu rõ. Không dùng tỷ lệ coverage thay cho ca rủi ro cao.
- Giao diện chạy trên môi trường local với dữ liệu demo; người dùng nghiệp vụ có thể thực hiện và kiểm tra kết quả. Kiểm màn hình hẹp phù hợp luồng dự kiến.
- Nếu có migration/seed thay đổi, chứng minh có thể khởi tạo và nâng cấp DB thử. Logs/audit không lộ bí mật, dữ liệu giao dịch đối chiếu được với báo cáo.
- Bản bàn giao ghi lệnh chạy, môi trường, tài khoản mẫu, mã test, kết quả, sai lệch còn mở và phần đã được chủ quán duyệt.
