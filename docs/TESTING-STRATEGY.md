# Kiot POS V1 · Testing Strategy

**Phase 9 · Chiến lược kiểm thử và tiêu chí nghiệm thu.** Nguồn: [Handoff V1](Kiot-POS-V1-Handoff.md), [RTM](TECHNICAL-REQUIREMENTS.md), [System Behavior](SYSTEM-BEHAVIOR.md), [OpenAPI](OPENAPI.json) và [Security Design](SECURITY-DESIGN.md). Mã `TC` là ca nguồn, `AT` là ca bổ sung trong RTM. `T9` là ca cần thêm ở Phase 9. Kết quả chạy thực tế được ghi theo milestone ở cuối tài liệu.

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

## 6. Kết quả kiểm thử M0 local

| Lệnh | Kết quả thực tế |
|---|---|
| `docker build --target backend-test -t my-kiot:m0-test .` | rustfmt và Clippy đạt, 3/3 unit test đạt. |
| `docker compose build app` | Cargo build, TypeScript check và Vite production build đạt. |
| `./scripts/Test-M0.ps1` | 6 nhóm API/PostgreSQL đạt (Node báo 7 test tính cả nhóm cha) và 2/2 ca Chrome đạt. Bao gồm mật khẩu tạm, hết phiên/hoạt động, phân quyền chéo chi nhánh, hết ca, DB constraints, seed chạy lại và đăng nhập qua cả `localhost` lẫn `127.0.0.1`. |
| `npm audit` trong `frontend/` | 0 lỗ hổng được npm báo tại thời điểm kiểm tra. |
| Demo local | Health trả `200` và DB `ok`; Docker hiện cổng `127.0.0.1:18081` cho app, không publish DB. `8080` đang dùng trên máy kiểm thử nên bản local được cấu hình `18081` qua `.env`. |

M0 xác minh phần FR-01/NFR-02 của TC-01, AT-01, T9-07/08 trên API đã triển khai. Các nhánh liên quan đến bill, quản trị tài khoản người khác, kho và báo cáo vẫn chờ milestone tương ứng.

## 7. Kết quả kiểm thử M1b local

| Lệnh | Kết quả thực tế |
|---|---|
| `docker build --target backend-test -t my-kiot:m0-test .` | rustfmt, Clippy và 5/5 unit test đạt, có ca số tiền nguyên VND và ngày kinh doanh qua nửa đêm. |
| `docker compose build app` | Build Rust, TypeScript và Vite đạt. |
| `./scripts/Test-M0.ps1 -IncludeSales` | 6 nhóm hồi quy M0, 5 nhóm API/PostgreSQL M1b và 3/3 ca Chrome đạt. |

M1b đã xác minh TC-01–07 và TC-14 trong phạm vi milestone, AT-02 phần tách món thường, AT-03/04, T9-01/05/09/10. Ca thực tế đo trang PDF rộng 80 mm, nhấn In trong Chrome, chặn tách hết món, ghi đúng một lượt thu khi chốt đồng thời, giữ bàn mở đến bill cuối, giữ số bill cũ khi nhập bù và từ chối nguyên thao tác khi lệch tiền giấy. Hệ thống gán giao dịch 01:30 ngày 01/06 vào ngày kinh doanh 31/05. Báo cáo doanh thu UI, duyệt món tặng và phần dấu vết tặng khi tách thuộc milestone sau.

## 8. Kết quả kiểm thử M2 local

| Lệnh | Kết quả thực tế |
|---|---|
| `docker build --target backend-test -t my-kiot:m0-test .` | rustfmt, Clippy và 5/5 unit test đạt. |
| `docker compose build app` | Build Rust, TypeScript và Vite đạt. |
| `./scripts/Test-M0.ps1 -IncludeM2` | 6 nhóm hồi quy M0, 5 nhóm M1b và 4 nhóm M2 trên API/PostgreSQL đạt; 4/4 ca Chrome đạt. |

M2 xác minh TC-08–10, AT-05–06 và T9-02/03/04/06/07/08 trong phạm vi milestone: bill 0đ, ghi món lỗi không làm đổi kho, tách phần món tặng theo cùng quyết định, từ chối trước/sau chốt và khi hai thao tác diễn ra đồng thời. Sửa/hủy bill giữ khoản thu và ngày kinh doanh gốc. Quản trị tài khoản được kiểm với chi nhánh ngoài phạm vi, mật khẩu tạm, thu hồi phiên khi khóa/đặt lại và bảo vệ Chủ quán hoạt động cuối cùng.

### Kết quả M3 · Kho và báo cáo

| Kiểm tra | Kết quả |
|---|---|
| Docker build target backend-test | rustfmt, Clippy và 6 unit test Rust pass. |
| Frontend TypeScript và Vite | npm run build pass. |
| scripts/Test-M0.ps1 -IncludeM3 | 20 ca API M0–M3 với PostgreSQL sạch và 5 ca Playwright trên Google Chrome pass. |
| Skydive trên Google Chrome, Compose thử riêng cổng 18082 | Thu ngân ghi đếm 27 khi tồn 28, nhập 10 thành 38. Xuất 39 bị chặn, tồn vẫn 38. Quản lý thấy tồn dự kiến 37 và duyệt thành 37; xuất thêm 1 thành 36. Đối chiếu tồn cuối kỳ 36 trên báo cáo kho. Màn hình doanh thu tải thành công. |
| Nâng cấp demo cổng 18081 | Migration 4 áp dụng thành công. Giữ 4 tài khoản, 1 bill, 1 khoản thu và 2 biến động mở sổ có sẵn. Health API và PostgreSQL báo ok. |

M3 kiểm TC-11–13, AT-07–09 và T9-11. API kiểm thêm duyệt đồng thời, gửi lại cùng khóa, từ chối chéo chi nhánh, tồn thay đổi trước lúc lưu phiếu, duyệt làm tồn âm, và báo cáo 01:30 qua ranh giới tháng với doanh thu điều chỉnh trên ngày gốc. Màn hình kiểm kho lưu một mặt hàng mỗi lần gửi. API nhận nhiều mặt hàng mỗi phiếu. Giới hạn một dòng chờ duyệt mỗi mặt hàng là đề xuất chưa được xác nhận.

## 9. Kết quả nghiệm thu M4 local

M3 đã được chủ quán duyệt. M4 chạy hai Compose project thử tách khỏi bản demo ở cổng 18081. Project hồi quy dùng cổng 18080; project Skydive dùng cổng 18082. Cả hai khởi tạo PostgreSQL sạch với migration 1–4, hai chi nhánh A/B và bốn tài khoản mẫu trước khi chạy ca. Tài khoản mẫu dùng thông tin từ tệp local của môi trường thử; không đưa mật khẩu vào biên bản.

| Bằng chứng | Kết quả |
|---|---|
| `docker buildx build --no-cache-filter backend-test --target backend-test --load -t my-kiot:m4-test .` | rustfmt và Clippy đạt, 6/6 unit test Rust đạt. |
| `docker compose build app` | Build Rust, TypeScript và Vite đạt. |
| `./scripts/Test-M0.ps1 -IncludeM4` | 21 ca API/PostgreSQL và 6/6 ca Playwright trên Chrome đạt. Log app, DB và migrate không chứa mật khẩu mẫu hoặc mật khẩu DB được dùng trong phép kiểm. |
| Skydive trên Google Chrome | Nhân viên A mở bàn A1, thêm một Cà phê sữa giá 40.000đ, mở tạm tính và bấm In. Chrome hiển thị PDF một trang với đúng tên món và tổng, bill trên bàn vẫn mở. Chủ quán xem được lựa chọn A, B và tổng hợp. Bill mở chưa làm tăng doanh thu. |
| Demo local cổng 18081 | API và PostgreSQL khỏe sau cập nhật. Trước và sau đều có 4 tài khoản, 1 bill, 1 khoản thu, 2 biến động kho và migration 4. |
| NFR-01 · Toàn vẹn | Tiêm lỗi khi ghi dòng thứ hai của bill tách trên DB thử. Bill nguồn, danh sách bàn, số bill và khóa yêu cầu không bị ghi dở. Trong ca mất phản hồi sau commit, trình duyệt gửi lại cùng khóa và nhận cùng ID khoản thu. |
| NFR-02–03 · Phiên, phạm vi và truy vết | Xác minh đổi mật khẩu tạm, thu hồi phiên, ranh giới idle 30 phút, CSRF và truy cập chéo chi nhánh. Lịch sử chỉnh/hủy, giờ thực thu, kho và doanh thu khớp với dữ liệu nguồn trong các ca. Kiểm thêm 01:30 qua năm mới và mốc mở ca 07:00. |
| NFR-04 · Kết nối và bill tạm | Chrome ở chiều rộng 390 px hiển thị bill tạm không cuộn ngang và không gửi request PDF. Mất mạng được mô phỏng bằng Playwright; chỉ báo cập nhật rồi phục hồi khi có mạng. PDF 80 mm được đo qua API và mở thực tế bằng Skydive. |

Hồi quy bao phủ các nhóm TC-01–14, AT-01–09 và T9-01–11 theo ma trận ở trên. Các ca tranh chấp kiểm kết quả hợp lệ khi gửi đồng thời; bộ chạy chưa cưỡng bức đủ hai thứ tự khóa cho mọi cặp lệnh. Chưa thử điện thoại hoặc máy in vật lý, HTTPS hay sao lưu/phục hồi môi trường thật. Giao diện kiểm kho vẫn lưu một mặt hàng mỗi lần gửi; giới hạn một dòng chờ duyệt mỗi mặt hàng vẫn là đề xuất. Dừng tại M4 để chủ quán nghiệm thu bản local.

## 10. Kết quả nghiệm thu M5 local

Chủ quán duyệt M4 và ba hạng mục M5. Chỉ nghiệm thu UI trên Google Chrome máy tính bằng Skydive, trên dữ liệu mẫu. Các ca hồi quy tự động chạy riêng tại cổng 18080; Skydive dùng cổng 18082; phiên phục hồi dùng cổng 18083. Không dùng volume demo để thử.

| Phạm vi | Kết quả thực tế |
|---|---|
| Rust và frontend | rustfmt, Clippy, 6 unit test Rust, TypeScript và Vite đạt. |
| API và hồi quy Chrome | `./scripts/Test-M0.ps1 -IncludeM5` chạy đạt 25 ca PostgreSQL/API và 6 ca Playwright Chrome, chưa tính các nhóm cha trong TAP. Các ca cũ dùng luồng nhập bù với giờ thực thu cố định khi chạy ngoài ca, đồng thời kiểm chốt trực tiếp ngoài ca bị từ chối. Quy tắc nghiệp vụ về giờ kinh doanh giữ nguyên. |
| Skydive · FR-01 | Quản lý chỉ thấy chi nhánh A, tạo ca, gán Nhân viên mẫu chưa có ca và thấy tên trong danh sách. Nhân viên đăng nhập ở tab riêng, mở bill bàn A1. Sau khi Quản lý bỏ gán, phiên Nhân viên hiển thị chưa có ca hợp lệ. API kiểm thêm chi nhánh B, ca tương lai, tài khoản ngoài phạm vi, CSRF, gửi lại và audit. |
| NFR-01 · Điều phối giao dịch | PostgreSQL giữ khóa hàng và ghi nhận cả hai lệnh đã vào hàng chờ trước khi nhả khóa. Đã chạy cả hai thứ tự cho từng cặp thêm món/chốt, từ chối tặng/chốt và xuất kho/duyệt. Chỉ ghi một khoản thu cho mỗi bill, không mất món đã lưu và không sinh tồn âm. Bộ API dùng ba phiên Nhân viên cùng một phiên Thu ngân. |
| Sao lưu và phục hồi | Sao lưu 3,17 giây, phục hồi 11,89 giây gồm lúc khởi động PostgreSQL riêng. Đối chiếu bill, dòng món, khoản thu, lịch sử, món tặng, tồn, biến động, kiểm đếm/duyệt, phân ca và audit khớp. Báo cáo doanh thu và kho khớp ở hai chi nhánh. Phiên đăng nhập cũ và bộ đếm thử mật khẩu không được khôi phục. |

Các số đo phục hồi dùng dữ liệu mẫu local. Lịch sao lưu, thời hạn giữ bản sao và mục tiêu khôi phục cho dữ liệu quán vẫn thuộc quyết định vận hành sau. Phạm vi M5 chỉ gồm tạo ca và gán hoặc bỏ gán; quản trị danh mục và thiết bị quán thuộc đợt sau. Hướng dẫn thao tác nằm trong [README](../README.md).

## 11. Kết quả nghiệm thu M6 local

Chủ quán duyệt M5 và phạm vi M6. Kiểm thử trên PostgreSQL sạch và Chrome máy tính. Project hồi quy dùng cổng 18080, Skydive dùng cổng 18082, bản phục hồi dùng cổng 18083.

| Hạng mục | Kết quả thực tế |
|---|---|
| Rust và frontend | rustfmt, Clippy, 6 unit test Rust, TypeScript và Vite đạt. OpenAPI kiểm đủ tham chiếu. |
| API và Chrome | `./scripts/Test-M0.ps1 -IncludeM6` đạt 29 ca API/PostgreSQL và 7 ca Playwright trên Chrome. |
| Skydive trên Chrome | Chủ quán tạo món `SKY-M6` và lưu cà phê sữa ở A từ 40.000đ lên 42.000đ. Chuyển sang B và thấy 45.000đ. Đã mở màn hình quản trị bàn; Chrome mất cửa sổ điều khiển trước khi hoàn tất ca thao tác bàn. |
| Ca Chrome tự động bổ sung | Sau đổi giá, bill nhập bù mới tại giờ thực thu cũ hiển thị và chốt đúng 40.000đ. Khi A1 có bill mở, UI báo chặn ngừng bàn. Sau khi hủy bill trống, ngừng thành công và bàn biến mất khỏi màn hình bán hàng. |
| API và giao dịch đồng thời | Chặn mã trùng, quyền vượt cấp/chi nhánh, giá quầy cũ, giá lịch sử không có và tiền giấy lệch. Giữ giá/tên đã lưu, kiểm giá mới đúng thời điểm hiệu lực và cả hai thứ tự mở bill hoặc ngừng bàn. Bàn có bill tách chỉ ngừng được sau khi xử lý cả bill gốc và bill con. |
| Phục hồi local | Bản phục hồi sang PostgreSQL riêng đối chiếu đúng dữ liệu M5, menu, bàn, giá và lịch sử, cùng báo cáo doanh thu và tồn hai chi nhánh. |

Migration 5 không suy ra giá trước thời điểm có lịch sử. Quy tắc này chỉ ảnh hưởng tới bill nhập bù mới. Hướng dẫn chạy và cấu hình nằm trong [README](../README.md).

## 12. Kết quả nghiệm thu M7 local

Chạy trên PostgreSQL sạch với project hồi quy cổng 18080, ca Skydive trên Chrome máy tính cổng 18082 và bản phục hồi cổng 18083. Tất cả dùng dữ liệu mẫu.

| Hạng mục | Kết quả thực tế |
|---|---|
| Rust và frontend | rustfmt, Clippy, 6 unit test Rust, TypeScript, Vite và build ảnh app đạt. |
| Hồi quy | `./scripts/Test-M0.ps1 -IncludeM7` đạt 33 ca API/PostgreSQL (4 ca M7) và 8 ca Playwright trên Chrome (1 ca M7). |
| Danh mục kho | Kiểm quyền tạo và đổi tên danh mục, bật theo dõi theo chi nhánh từ tồn 0, mã trùng và số nguyên cho chai/lon trên API/PostgreSQL. Ca Playwright M7 tạo mặt hàng và bật theo dõi qua Chrome. |
| Phiếu kiểm và dữ liệu cũ | Hai lệnh lệch đồng thời chỉ lưu một dòng chờ. Phiếu có dòng xung đột được hoàn tác toàn bộ. Các dòng chờ cũ giữ nguyên; duyệt bị chặn tới khi từ chối dòng trùng có lý do. Kiểm lại phép tính 28 → đếm 27 → nhập 10 → duyệt thiếu 1 → 37. |
| Skydive trên Chrome | Chủ quán lưu một phiếu gồm nước lon và cà phê hạt. Sau khi nhập thêm 10 lon, màn hình duyệt hiển thị tồn lúc đếm 28, đếm thực tế 27, tồn hiện tại 38 và tồn sau duyệt 37. Báo cáo hiển thị 37 lon; từ sổ kho mở được đúng phiếu có cả hai dòng, trạng thái duyệt, thông tin người/thời điểm và lý do. |
| Phục hồi | Sao lưu 1,09 giây, phục hồi vào PostgreSQL riêng 5,41 giây gồm thời gian khởi động database. Dữ liệu nguồn, danh mục, phiếu kiểm và báo cáo đối chiếu khớp. |
