# Kiot POS V1
*Phần mềm tính tiền và quản lý cho quán café, bar nhiều chi nhánh*

## Giới thiệu trong 30 giây

Kiot POS theo một bàn từ lúc khách gọi món đến lúc thanh toán. Nhân viên ghi món và xem tạm tính ngay trên màn hình. Thu ngân tách hóa đơn và chốt tiền mặt. Quản lý xem lại các khoản điều chỉnh và duyệt chênh lệch kho. Chủ quán xem doanh thu từng chi nhánh hoặc toàn hệ thống để biết khung giờ nào bán tốt.

## Một ca làm việc trên Kiot POS

1. **Nhận bàn và gọi món.** Nhân viên chọn bàn, ghi giờ khách vào, thêm món và cập nhật số lượng. Khi khách hỏi tổng tiền, nhân viên mở tạm tính trên màn hình. Bấm **In** sẽ mở bản in khổ 80 mm.
2. **Tính tiền và trả bàn.** Thu ngân có thể tách món sang hóa đơn riêng trước khi thanh toán. Nếu một nhóm khách trả trước, bàn vẫn ở trạng thái đang phục vụ cho đến khi xử lý hết hóa đơn mở.
3. **Xử lý ngoại lệ.** Nhân viên ghi lý do tặng món, món lỗi, làm lại hoặc đổi món. Quản lý hoặc chủ quán có thể duyệt món tặng và sửa hoặc hủy hóa đơn đã thanh toán. Lịch sử cho biết ai đã sửa, sửa lúc nào, vì sao và chênh bao nhiêu tiền.
4. **Ghi sổ khi thu tiền tay.** Nếu mất kết nối hoàn toàn, quán thu tiền thủ công. Khi có kết nối lại, thu ngân mở hóa đơn cũ hoặc tạo hóa đơn mới, ghi đúng giờ thực thu. Hệ thống chỉ cho chốt khi số tiền trên giấy khớp tổng trên màn hình.
5. **Kiểm kho và xem báo cáo.** Thu ngân ghi nhập, xuất và số đếm cuối ngày. Quản lý hoặc chủ quán duyệt chênh lệch trước khi số tồn được cập nhật. Chủ quán có thể xem doanh thu theo giờ, ngày hoặc tháng và mở sổ kho từng mặt hàng để xem nguyên nhân thay đổi.

## Mỗi người dùng làm gì?

| Vai trò | Việc hằng ngày |
|---|---|
| Nhân viên | Nhận bàn, ghi món, ghi món tặng hoặc món lỗi, xem và in tạm tính tại chi nhánh được phân ca. |
| Thu ngân | Tách hóa đơn, chốt tiền mặt, nhập bù, ghi nhập xuất và kiểm kho tại chi nhánh được phân ca. |
| Quản lý | Xếp ca, quản lý tài khoản nhân viên và thu ngân, duyệt ngoại lệ, đặt giá, quản lý bàn và bật theo dõi mặt hàng kho tại các chi nhánh phụ trách. |
| Chủ quán | Quản lý danh mục món và mặt hàng kho dùng chung, xem báo cáo từng chi nhánh và báo cáo tổng hợp. |

Quản lý và chủ quán có thể thực hiện công việc của các vai trò cấp dưới trong phạm vi chi nhánh được cấp.

## Những gì đã hoàn thành từ M0 đến M7

| Mốc | Kết quả nhìn từ quán |
|---|---|
| **M0 · Tài khoản và chi nhánh** | Bản demo có hai chi nhánh và mỗi vai trò một tài khoản mẫu. Người dùng đổi mật khẩu tạm khi đăng nhập lần đầu và đăng nhập lại sau 30 phút không thao tác. |
| **M1a · Phục vụ và tính tiền** | Từ nhận bàn, ghi món, xem tạm tính và mở bản in đến chốt tiền mặt. Có lưu lịch sử hủy hóa đơn trống. |
| **M1b · Tách hóa đơn và nhập bù** | Chia tiền trước khi chốt. Khoản thu tay được ghi theo giờ khách thực trả. Nếu có hóa đơn mở, thu ngân dùng lại hóa đơn đó. |
| **M2 · Món tặng, hóa đơn và tài khoản** | Ghi lý do món tặng và món lỗi; quản lý hoặc chủ quán duyệt món tặng. Thu ngân chốt được hóa đơn 0 đồng. Sửa hoặc hủy hóa đơn đã chốt có lịch sử. Quản lý được tạo, khóa, đặt lại mật khẩu tài khoản trong phạm vi được cấp. |
| **M3 · Kho và doanh thu** | Ghi nhập, xuất, đếm thực tế và duyệt chênh lệch. Báo cáo cho biết khi nào bán nhiều và từng chi nhánh còn bao nhiêu hàng. Doanh thu lúc 01:30 sáng vẫn tính vào ngày kinh doanh hôm trước. |
| **M4 · Nghiệm thu bản demo** | Chạy lại luồng bán hàng, kho và báo cáo trên Chrome với dữ liệu mẫu sạch, bao gồm mở bản in tạm tính và kiểm tra quyền xem báo cáo. |
| **M5 · Phân ca và phục hồi dữ liệu** | Quản lý tạo ca và gán người ở chi nhánh phụ trách. Đã thử sao lưu rồi phục hồi dữ liệu và đối chiếu lại báo cáo. |
| **M6 · Menu, giá và bàn** | Các chi nhánh dùng chung danh sách món, có thể đặt giá riêng. Nhập bù hóa đơn mới dùng giá tại giờ thực thu nếu đã có lịch sử giá. Chỉ ngừng sử dụng bàn khi không còn hóa đơn mở. |
| **M7 · Danh mục kho và truy vết** | Chi nhánh chọn mặt hàng để theo dõi. Một phiếu kiểm ghi được nhiều mặt hàng. Khi đã có chênh lệch chờ duyệt, hệ thống chặn dòng lệch mới cho cùng mặt hàng tại chi nhánh. Từ báo cáo có thể mở lại phiếu kiểm gốc để xem số đếm, người ghi, người duyệt và lý do. |

## Kịch bản demo 5 phút

| Thời gian | Thao tác trên màn hình | Điểm cần nói |
|---|---|---|
| **0:00–1:30** | Dùng tài khoản Nhân viên mở bàn mẫu, thêm hai món và mở **Tạm tính**. | “Khách hỏi tổng bao nhiêu, nhân viên xem ngay trên màn hình. Cần giấy thì bấm In.” |
| **1:30–2:45** | Dùng tài khoản Thu ngân tách một món sang hóa đơn riêng, chốt tiền mặt hóa đơn đó rồi chốt hóa đơn còn lại. | “Một nhóm trả trước, bàn vẫn mở cho đến khi xử lý xong hóa đơn cuối.” |
| **2:45–4:15** | Dùng tài khoản Quản lý mở một phiếu chênh lệch mẫu đã chuẩn bị. Sau khi duyệt, vào **Báo cáo → Nhập xuất tồn → Xem sổ kho → Mở phiếu kiểm kho**. | “Sổ ghi 28 lon, đếm thực tế 27. Quán nhập thêm 10 trước khi duyệt. Hệ thống điều chỉnh thiếu 1 lon trên số tồn hiện tại là 38, nên còn 37 lon.” |
| **4:15–5:00** | Dùng tài khoản Chủ quán xem doanh thu một chi nhánh, rồi chuyển sang chế độ tổng hợp. | “Có thể xem giờ nào bán tốt để bố trí ca làm, rồi đối chiếu riêng từng chi nhánh.” |

**Chuẩn bị trước buổi demo.** Mở Kiot POS trên Chrome máy tính với dữ liệu mẫu. Kiểm tra ca của tài khoản Nhân viên và Thu ngân còn hiệu lực, chọn một bàn trống, chuẩn bị phiếu kiểm hai mặt hàng và chọn kỳ báo cáo có dữ liệu. Dùng hồ sơ Chrome riêng cho các vai trò nếu muốn chuyển nhanh giữa các màn hình.

## Phạm vi bản giới thiệu

Bản V1 đã được chủ dự án duyệt đến M7 và chạy trên máy tính dùng để demo. Thanh toán hiện dùng tiền mặt. Kho ghi nhập và xuất thủ công, gồm cả nguyên liệu. Báo cáo hiện tập trung vào doanh thu và tồn kho. Thanh toán chuyển khoản, báo cáo lãi, xem báo cáo từ xa qua Internet và thử nghiệm máy in tại quán thuộc phạm vi triển khai sau.
