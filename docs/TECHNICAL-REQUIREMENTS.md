# Kiot POS V1 · Technical Requirements

**Bản rà soát Phase 1, cập nhật theo xác nhận đầu Phase 2.** Nguồn nghiệp vụ là [Kiot-POS-V1-Handoff.md](Kiot-POS-V1-Handoff.md). Giữ nguyên mã `FR` và `TC`. Mã `NFR`, `GAP` và `AT` chỉ yêu cầu chất lượng, khoảng trống và ca nghiệm thu bổ sung. Các ca nghiệm thu chưa được chạy.

## 1. Mục tiêu, yêu cầu và phạm vi đã xác nhận

| Mục tiêu nghiệp vụ | Dấu hiệu nghiệm thu |
|---|---|
| Tính tiền chính xác tại quán | Bill phản ánh đúng món và số lượng; tách bill bảo toàn món và giá trị; yêu cầu chốt bị gửi lại chỉ sinh một giao dịch có hiệu lực. |
| Xem doanh thu từ xa | Quản lý xem chi nhánh được cấp; chủ quán xem từng chi nhánh và tổng hợp; ca qua nửa đêm, bill nhập bù và bill điều chỉnh được tính về kỳ đúng. |
| Kiểm soát tồn và chênh lệch | Thu ngân ghi nhập/xuất và số đếm thực tế; điều chỉnh chênh lệch có lý do, phê duyệt và dấu vết riêng với bill. |

- **Vai trò:** Nhân viên nhập/thêm món và xem/in bill tạm. Thu ngân trở lên được tách bill trước thanh toán, chốt tiền mặt, nhập bù và vận hành kho. Quản lý/chủ quán sửa hoặc hủy bill đã chốt và duyệt nghiệp vụ. Quyền kế thừa trong phạm vi chi nhánh được cấp; người có quyền duyệt có thể tự duyệt, với người lập và người duyệt được ghi riêng.
- **Luồng chuẩn:** Mở bàn và bill → nhập hoặc thêm món → xem/in bill tạm → tùy chọn tách bill → chốt tiền mặt → đóng bàn khi không còn bill mở. Giờ khách vào và giờ chốt là hai thông tin riêng.
- **Luồng ngoại lệ:** Khi mất mạng hoàn toàn, quán thu thủ công. Thu ngân mở và chốt chính bill cũ nếu có hoặc tạo bill mới có số tự cấp nếu chưa có. Nhập bù lưu giờ thực thu và giờ nhập. Sửa/hủy sau chốt giữ lịch sử và điều chỉnh doanh thu về ngày kinh doanh gốc; ghi chênh lệch và lý do, không tạo giao dịch hoàn hoặc thu thêm.
- **Kho:** Quản lý chai/lon theo đơn vị hàng; nguyên liệu xuất thủ công. Kiểm kho dùng số đếm thực tế và tồn ghi nhận, có duyệt điều chỉnh chênh lệch. Bill, món tặng và món lỗi không tự sinh phiếu kho.
- **Ngoài phạm vi V1:** VNPAY, thanh toán ngoài tiền mặt, đồng bộ bán hàng khi mất mạng, tự trừ kho từ bill/công thức, khuyến mãi tự động, lợi nhuận và thống kê lượng khách.

## 2. Ràng buộc kỹ thuật và yêu cầu chất lượng

Rust, React với TypeScript và kiến trúc Modular Monolith là định hướng đã xác định. Stack Axum, Tokio, SQLx, PostgreSQL và Docker Compose local đã được duyệt ở Phase 2. Bản thử chỉ chạy trên máy tính và dùng hai chi nhánh mẫu với bốn vai trò. Cách xác thực và phiên bản thư viện được chốt ở các pha thiết kế liên quan. REST API cần được thiết kế theo hướng API-first trước khi lập trình.

| ID | Yêu cầu chất lượng | Cách xác minh dự kiến |
|---|---|---|
| NFR-01 | Toàn vẹn khi thao tác đồng thời và gửi lại. Lưu tiền VND chính xác bằng kiểu số nguyên hoặc số thập phân chính xác, không dùng số thực dấu phẩy động. | Hai tác vụ cùng chốt, thêm món giao nhau với chốt, tách bill bị lỗi giữa chừng, gửi lại và kiểm tra phép tính tiền. |
| NFR-02 | Máy chủ kiểm tra vai trò và phạm vi chi nhánh cho cả đọc, ghi, lịch sử và báo cáo. | Thử từng thao tác bằng tài khoản thiếu quyền và bằng dữ liệu ngoài chi nhánh được cấp. |
| NFR-03 | Truy vết trạng thái, phiên bản và người thao tác. Tách thời điểm nghiệp vụ khỏi thời điểm nhập. | Đối chiếu bill nhập bù, bill sửa/hủy và phiếu điều chỉnh đã duyệt với dữ liệu nguồn. |
| NFR-04 | Web dùng trên máy quầy và điện thoại có kết nối; có phương án dùng bill tạm trên điện thoại khi in lỗi. | Thử trên thiết bị quán chọn, mô phỏng lỗi in và mất mạng rồi nhập bù. |
| NFR-05 | Chỉ tiêu tốc độ, tải, lưu lịch sử, sao lưu và khôi phục còn mở. Số liệu hiện có là 3 nhân viên và 1 thu ngân trong một ca điển hình. | Lấy số thiết bị cùng hoạt động, thiết bị in và mức mất dữ liệu/thời gian gián đoạn chấp nhận được trước khi chốt tiêu chí vận hành. |

## 3. Requirement Traceability Matrix

Cột thiết kế ghi nơi dự kiến chịu trách nhiệm. Đây là ranh giới để thảo luận ở Phase 2; hợp đồng API, sơ đồ dữ liệu vật lý và thư viện vẫn đang mở.

| Nguồn | Năng lực cần thiết | Khu vực thiết kế dự kiến | Nghiệm thu nguồn | Khoảng trống hoặc ca bổ sung |
|---|---|---|---|---|
| FR-01 | Vai trò, ca, chi nhánh và tự duyệt | Identity/Authorization, Branch, Shift; kiểm tra tại máy chủ | TC-01, TC-12 | GAP-04; AT-01 |
| FR-02 | Mở bàn/bill, ghi giờ đến, thêm món, xem/in tạm | Table, Menu, Billing; UI quầy/điện thoại | TC-02, TC-14 | GAP-04, GAP-08 |
| FR-03 | Tách bill trước thu tiền và giữ bàn mở | Billing; dữ liệu bill gốc–bill tách và trạng thái bàn | TC-03, TC-04 | AT-02 |
| FR-04 | Chốt tiền mặt một lần | Billing/Cash Payment; lưu nhất quán trong cơ sở dữ liệu | TC-05, TC-14 | AT-03 |
| FR-05 | Nhập bù, mở bill cũ hoặc tạo bill mới khi chưa có; giờ thực thu và giờ nhập | Billing/Cash Payment; cấp số và xử lý gửi lại | TC-06, TC-07 | GAP-01, GAP-03, GAP-12; AT-03, AT-04 |
| FR-06 | Sửa/hủy bill đã chốt, giữ bản gốc và chênh lệch | Billing, Audit, Reporting | TC-08, TC-09 | GAP-02; AT-05 |
| FR-07 | Tặng món, ghi món lỗi, duyệt trước/sau | Billing, Approval, Audit | TC-10 | GAP-04, GAP-09; AT-06 |
| FR-08 | Kho thủ công, kiểm đếm và duyệt điều chỉnh | Inventory, Approval, Audit | TC-11, TC-12 | GAP-05; AT-07 |
| FR-09 | Tổng hợp doanh thu theo giờ, ngày và tháng | Reporting; quy tắc ngày kinh doanh | TC-06, TC-08, TC-09, TC-13 | GAP-01, GAP-02; AT-05, AT-08 |
| FR-10 | Báo cáo kho và tra cứu món tặng, quyết định duyệt | Inventory, Approval, Reporting | TC-10, TC-11 | AT-09 |

### Ca nghiệm thu bổ sung đề xuất

| ID | Điều cần kiểm thử |
|---|---|
| AT-01 | Truy cập chéo chi nhánh vào báo cáo, lịch sử bill và phê duyệt, bên cạnh thao tác bill của TC-01. |
| AT-02 | Tách bill có món tặng và số lượng lớn hơn một; tổng tiền thực trả, tổng số lượng và thông tin tặng được bảo toàn. Chặn tách toàn bộ món vì bill gốc phải còn món. |
| AT-03 | Mất phản hồi sau khi máy chủ đã chốt; gửi lại cùng thao tác trả về kết quả đã ghi, không tạo thu tiền lần hai. |
| AT-04 | Hai yêu cầu tạo bill nhập bù độc lập nhận hai số khác nhau. Khi gửi lại cùng một yêu cầu, nhận kết quả bill đã tạo; không nhận diện trùng nghiệp vụ giữa hai lần nhập độc lập. |
| AT-05 | Điều chỉnh liên tiếp rồi hủy một bill. Báo cáo dùng giá trị hiệu lực, lịch sử giữ từng phiên bản, chênh lệch và lý do; không sinh giao dịch hoàn/thu thêm. |
| AT-06 | Quản lý từ chối món tặng sau khi đã thu tiền; lưu quyết định và lý do. Bill, tiền thu và doanh thu giữ nguyên trừ khi có thao tác sửa bill riêng. |
| AT-07 | Tồn lúc đếm 28, đếm 27, sau đó nhập thêm 10. Duyệt thiếu 1 trên tồn hiện tại 38 cho kết quả 37; gửi lại thao tác duyệt không trừ thêm. |
| AT-08 | Kiểm tra 07:00 và 01:30 hôm sau theo giờ Việt Nam, gồm ranh giới tháng/năm. Giao dịch ngoài ca nằm ngoài V1. |
| AT-09 | Lọc nhập–xuất–tồn và món tặng theo hai chi nhánh, truy đến phiếu kiểm và lần duyệt, đối chiếu kết quả với dữ liệu nguồn. |

## 4. Gap Analysis và rủi ro

**Blocking** chặn việc chốt thiết kế hoặc nghiệm thu phần bị ảnh hưởng. **Non-blocking** có thể giải quyết song song với kiến trúc tổng thể. **Can be deferred** có thể lùi đến pilot hoặc sau V1 theo phạm vi ghi rõ.

| ID | Mức | Khoảng trống / rủi ro và ảnh hưởng |
|---|---|---|
| GAP-01 | Đã chốt | Chi nhánh Việt Nam, 01:30 thuộc ngày kinh doanh hôm trước. Xử lý giao dịch ngoài ca nằm ngoài V1. |
| GAP-02 | Đã chốt | Lưu chênh lệch và lý do. V1 không ghi giao dịch chi hoàn hoặc thu thêm. |
| GAP-03 | Đã chốt cho bill mới | Hệ thống cấp số duy nhất cho bill mới. Chống gửi lại cùng yêu cầu; hai lần tạo bill độc lập vẫn có thể ghi trùng lần thu ngoài hệ thống. Bill cũ xem GAP-12. |
| GAP-04 | Non-blocking · Quyền quản trị | Nhân viên được sửa số lượng, bỏ món và đánh dấu tặng/lỗi trên bill mở. Quản lý được tạo, khóa và đặt lại mật khẩu cho nhân viên/thu ngân thuộc chi nhánh phụ trách. M5 có quản trị phân ca. M6 Chủ quán quản trị menu chung; Quản lý chỉnh giá, trạng thái bán và bàn trong chi nhánh phụ trách. Giảm giá ngoài món tặng chưa xác nhận là tính năng V1. |
| GAP-05 | Đã chốt | Áp chênh lệch tại lúc đếm lên tồn tại lúc duyệt. Giữ riêng số đếm, căn cứ tính chênh lệch và hành động duyệt. |
| GAP-06 | Non-blocking · Kiến trúc vận hành | Chạy local để duyệt và test trước; cloud tính sau. Thiết bị in, tải cao điểm và nhu cầu thử qua Wi-Fi nội bộ còn mở. |
| GAP-07 | Can be deferred · Chốt trước pilot có dữ liệu thật | Chưa có mức mất dữ liệu chấp nhận được, thời gian phục hồi, thời gian lưu lịch sử và người chịu trách nhiệm chạy thử phục hồi. |
| GAP-08 | Đã chốt xuất PDF; thiết bị thật để sau | Xem bill tạm trên web. Bấm In mở PDF 80 mm để xem/in. Model và kết nối máy in thật sẽ xác nhận trước khi sử dụng tại quán. |
| GAP-09 | Đã chốt sau thanh toán | Nếu từ chối, lưu quyết định và lý do; giữ nguyên số tiền trên bill. Nếu cần đổi tiền, dùng luồng sửa bill riêng. |
| GAP-10 | Can be deferred · Sau V1 | VNPAY, đồng bộ offline, tự động hóa kho từ bill hoặc công thức và báo cáo lợi nhuận. |
| GAP-11 | Non-blocking · Thiết kế tách bill | Đã chốt bill gốc còn ít nhất một món. Cần chi tiết hóa cách giữ dấu vết duyệt khi chuyển một phần dòng món tặng. |
| GAP-12 | Đã chốt | Nếu đã có bill mở, thu ngân mở và chốt chính bill đó theo giờ thực thu. Tạo bill mới nếu chưa có bill. |

## 5. Đề xuất để thảo luận ở Phase 2

- **Giả định làm việc:** V1 quản lý chuỗi chi nhánh của cùng một đơn vị kinh doanh. Quy mô pilot và nhu cầu phục vụ nhiều doanh nghiệp độc lập chưa được xác nhận.
- **Đề xuất:** Giữ một backend Rust triển khai như Modular Monolith, ứng dụng web React và một cơ sở dữ liệu giao dịch. Ưu tiên thiết kế nhất quán cho bill, thanh toán, kho và audit trước khi quyết định tách module vật lý. Không bổ sung dịch vụ ngoài để xử lý ca đồng thời thông thường trong V1.
- **Đề xuất:** Báo cáo doanh thu dựa trên giá trị bill hiệu lực và ngày kinh doanh gốc. Giá trị này không biểu thị tiền hoàn thực tế.
- **Đề xuất:** Tách trạng thái duyệt món tặng khỏi trạng thái thanh toán của bill. Giữ tồn ghi nhận và số đếm chờ duyệt riêng. Chính sách sau từ chối sẽ theo GAP-09.

**Kết luận cập nhật:** Đã chốt quy tắc nhập bù từ bill cũ, giá món theo chi nhánh, chặn tồn âm và chỉ mở PDF 80 mm khi bấm In. Xem [kiến trúc](ARCHITECTURE.md), [backend](BACKEND-DESIGN.md), [frontend](FRONTEND-DESIGN.md), [cơ sở dữ liệu](DATABASE-DESIGN.md) và [hợp đồng API](API-SPECIFICATION.md).

**Xác nhận Phase 7:** lệch giữa tiền trên giấy và tổng server thì chặn chốt. Chỉ hết phiên khi không thao tác 30 phút. Quản lý được tạo, khóa và đặt lại mật khẩu cho nhân viên/thu ngân thuộc chi nhánh phụ trách. Tài khoản dùng mật khẩu tạm phải đổi ở lần đăng nhập đầu. Xem [Security Design](SECURITY-DESIGN.md) và [System Behavior](SYSTEM-BEHAVIOR.md).
