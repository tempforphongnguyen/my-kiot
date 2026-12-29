# Kiot POS V1 · React Frontend Design

**Phase 4 · Stack đã duyệt.** React + TypeScript, Vite, React Router, Tailwind CSS và TanStack Query theo [ADR-004](ADR.md). Nguồn yêu cầu: [Handoff](Kiot-POS-V1-Handoff.md), [Technical Requirements](TECHNICAL-REQUIREMENTS.md) và [Backend Design](BACKEND-DESIGN.md). Bản duyệt chạy trên một máy tính với hai chi nhánh mẫu; kiểm tra bố cục hẹp bằng chế độ mô phỏng của trình duyệt.

## 1. Cấu trúc frontend

| Khu vực dự kiến | Trách nhiệm |
|---|---|
| `app`, `routes`, `layouts` | Khởi tạo ứng dụng, điều hướng, nạp phiên, khung màn hình bán hàng/quản trị và trang in. |
| `pages` | Ghép các feature thành màn hình theo route. |
| `features` | `auth`, `tables`, `bill`, `checkout`, `backfill`, `inventory`, `approvals`, `reports`; chứa component, hook truy vấn/ghi, form, quy tắc hiển thị và dịch vụ dành riêng cho feature. |
| `shared/ui` | Thành phần dùng lại đã có nhu cầu, như trạng thái tải/lỗi, bảng, hộp xác nhận, trường nhập, thông báo và chỉ báo quyền đọc. |
| `shared/api`, `shared/types` | API client cùng origin, kiểu request/response theo OpenAPI, ánh xạ lỗi, request ID và khóa gửi lại khi có. Kiểu nội bộ giao diện để cạnh feature nếu không dùng chung. |

**Đề xuất dùng React Router ở mức điều hướng**, để TanStack Query quản lý vòng đời dữ liệu API và tránh có hai cơ chế cache độc lập. Route bảo vệ trải nghiệm điều hướng; backend vẫn kiểm tra quyền và chi nhánh trên mọi request. [React Router – Picking a Mode](https://reactrouter.com/start/modes), [TanStack Query – Important Defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults).

### Phân loại state

| Loại | Nội dung | Cách quản lý đề xuất |
|---|---|---|
| Local state | Form số lượng, lý do, món chọn để tách, xác nhận, bản nháp nhập kho | React state theo màn hình; hiển thị cảnh báo nếu rời màn hình khi có thay đổi chưa lưu. |
| Global state nhỏ | Ngữ cảnh phiên, bố cục điều hướng | Context khi nhiều màn hình cần, với dữ liệu tài khoản lấy từ API. Không lưu token phiên vào browser storage. |
| URL state | Chi nhánh đang xem, mã bill, khoảng ngày và bộ lọc báo cáo | Route và query params; xác minh phạm vi trên máy chủ. |
| Server state | Quyền, bàn, menu, bill, phiên bản, kiểm kho, phê duyệt và báo cáo | TanStack Query. Khóa cache gồm ngữ cảnh chi nhánh và bộ lọc. Xóa dữ liệu phiên khi đăng xuất; đổi chi nhánh không tái sử dụng dữ liệu của chi nhánh khác. Làm mới truy vấn bị ảnh hưởng sau mỗi thao tác. |

Các thay đổi tiền, tồn và trạng thái chốt chỉ hiển thị là thành công sau khi backend xác nhận. Trên bàn đang mở, có thể làm mới khi quay lại tab; dùng khoảng làm mới định kỳ nếu đợt thử cho thấy cần. [React – Managing State](https://react.dev/learn/managing-state), [TanStack Query – Mutations](https://tanstack.com/query/latest/docs/framework/react/guides/mutations).

## 2. Màn hình và điều hướng

Route dưới đây là URL giao diện dự kiến; hợp đồng REST được chốt ở Phase 6.

| Màn hình / URL dự kiến | Người dùng | Nội dung và thao tác chính | Truy xuất |
|---|---|---|---|
| Đăng nhập `/login` và ngữ cảnh chi nhánh | Tất cả | Nạp phiên, hiển thị chi nhánh/ca được cấp; nếu không có ca hoặc quyền thì giải thích và chặn vào chức năng liên quan. | FR-01 |
| Sơ đồ bàn `/branches/:id/tables` | Nhân viên trở lên | Phân biệt bàn trống/đang phục vụ bằng chữ và trạng thái; hiển thị số bill mở; chọn bàn để mở bill hoặc vào bill đang phục vụ. | FR-01, FR-02 |
| Chi tiết bill `/branches/:id/bills/:billId` | Nhân viên trở lên | Giờ khách vào, chọn món, số lượng, tổng. Nhân viên sửa số lượng, bỏ món, đánh dấu tặng/lỗi trên bill mở. Thu ngân trở lên thấy tách/chốt; bill đã chốt chỉ cho quản lý/chủ sửa hoặc hủy. | FR-02–FR-07 |
| Bill tạm `/branches/:id/bills/:billId/preview` | Nhân viên trở lên | Tên món, số lượng, giá trị và tổng tạm tính từ một phiên bản bill trên màn hình. Chỉ tạo PDF khi bấm In. Nếu có cập nhật sau khi mở, yêu cầu làm mới trước khi xuất bản mới. | FR-02 |
| Tra cứu và nhập bù `/branches/:id/bills`, `/branches/:id/backfill` | Thu ngân trở lên | Mở và chốt chính bill cũ; tạo bill mới nếu chưa có. Nhập giờ thực thu, giờ khách vào nếu biết, xem giờ nhập do máy chủ ghi. | FR-05, FR-06 |
| Kho trong màn hình Chi nhánh | Thu ngân trở lên | Nhập/xuất thủ công, xem tồn ghi nhận, nhập số đếm cuối ngày, xem chênh lệch và lý do. Tách trạng thái chờ duyệt khỏi tồn đã cập nhật. | FR-08, FR-10 |
| Phê duyệt `/approvals` | Quản lý, chủ quán | Lọc món tặng/điều chỉnh kho theo chi nhánh, xem người lập, lưu quyết định và lý do. Sau từ chối món tặng đã thanh toán, bill giữ nguyên; nếu cần đổi số tiền, mở nghiệp vụ sửa bill riêng. | FR-01, FR-07, FR-08 |
| Báo cáo trong màn hình Chi nhánh | Quản lý, chủ quán | Lọc chi nhánh và kỳ; xem doanh thu theo giờ/ngày/tháng, nhập–xuất–tồn và đối chiếu món tặng. Chủ quán có lựa chọn tổng hợp. | FR-09, FR-10 |
| Tài khoản `/accounts` | Quản lý, Chủ quán | Quản lý tạo, khóa và đặt lại mật khẩu cho nhân viên/thu ngân trong phạm vi. Đăng nhập bằng mật khẩu tạm lần đầu sẽ mở màn hình đổi mật khẩu. | FR-01 |

Trên màn hình rộng, khu vực bán hàng đặt danh mục món và bill cạnh nhau. Trên màn hình hẹp, người dùng chuyển giữa danh mục và bill, với nút mở bill và tổng tạm rõ ràng. Thanh điều hướng ưu tiên Bàn và Bill cho nhân viên/thu ngân, Duyệt và Báo cáo cho quản lý. Không mở quyền báo cáo hoặc quyền sửa bill bằng cách chỉ thay URL trên UI.

## 3. Luồng tương tác quan trọng

### Gọi món → bill tạm → chốt

1. Nhân viên chọn bàn, mở bill, nhập giờ khách vào và thêm món. Chỉ sửa/bỏ món khi bill còn mở. Nếu bỏ món cuối, nhân viên có thể hủy bill trống và trả bàn về trống khi không còn bill mở khác. Đánh dấu tặng/lỗi hiển thị lý do và ghi chú; dòng tặng ghi rõ khách trả 0 đồng.
2. Bill tạm mở dưới dạng màn hình web, lấy nội dung đã lưu. Nút **In** mới tạo PDF khổ rộng 80 mm từ phiên bản đang hiển thị và mở PDF để xem hoặc in. Thao tác xem bill tạm không phát sinh tệp.
3. Thu ngân xác nhận số tiền và chốt tiền mặt, kể cả tổng 0đ khi bill có món. Nếu món tặng bị từ chối trước chốt, tải giá gốc đã lưu và yêu cầu xác nhận lại tổng mới. Khi tách, hiển thị bill gốc và bill mới, số lượng chuyển và tổng mỗi bên trước khi lưu. Bill gốc phải còn món; bàn vẫn đang phục vụ khi còn bill mở.
4. Bill đã chốt hiển thị giờ khách vào, giờ chốt, giá trị hiện tại và lịch sử theo quyền. Hộp sửa/hủy yêu cầu lý do, hiển thị giá trị trước/sau và khoản chênh lệch; V1 chỉ ghi nhận thông tin đó.

### Nhập bù → báo cáo

Thu ngân tìm và mở bill cũ nếu có rồi chốt chính bill đó theo giờ thực thu. Nếu chưa có, nhập món để tạo bill mới do hệ thống cấp số. `Giờ khách vào` và `Giờ thực thu` là hai trường riêng; `Ngày giờ nhập` do server ghi read-only. UI dùng ngày kinh doanh trả từ server, ví dụ thu lúc 01:30 ngày 16 được báo vào ngày kinh doanh 15.

### Kiểm đếm → phê duyệt

Hiển thị tồn ghi nhận và số đếm cạnh nhau, kèm chênh lệch được lưu tại lúc đếm. Màn hình duyệt phân biệt tồn lúc đếm với tồn hiện tại; nếu từ 28 đếm ra 27, sau đó tồn tăng lên 38, bản xem trước điều chỉnh hiển thị −1 và kết quả 37 theo dữ liệu server. Không tự trừ kho khi ghi món hoặc chốt bill.

## 4. Validation, trạng thái và khả năng sử dụng

| Tình huống | Hành vi giao diện |
|---|---|
| Tải lần đầu hoặc chuyển phạm vi | Hiển thị trạng thái tải đúng khu vực; vô hiệu hóa nút dựa trên dữ liệu chưa sẵn sàng. Không hiển thị nhầm bill cũ khi chuyển chi nhánh. |
| Danh sách rỗng | Phân biệt bàn chưa có bill, không có mục chờ duyệt, và không có dữ liệu trong kỳ lọc. Chỉ gợi ý thao tác mà vai trò thực hiện được. |
| Dữ liệu form sai | Báo cạnh trường, đưa focus đến lỗi đầu tiên, giữ nội dung đã nhập. Ví dụ không cho tách vượt số món, chênh lệch kho cần lý do và giờ thực thu phải được cung cấp. Backend xác minh lần cuối. |
| Backend trả 401/403/404 | Yêu cầu đăng nhập lại hoặc hiện trạng thái thiếu quyền/không tìm thấy. Sau 30 phút không thao tác, khóa giao diện và dọn dữ liệu phiên cũ; không tự gửi lại một thao tác ghi sau khi đăng nhập. |
| Bill hiện tại khác phiên bản đang xem | Báo bill đã thay đổi, hiển thị bản mới để đối chiếu và yêu cầu xác nhận lại nếu người dùng vẫn muốn tiếp tục. Không tự áp lại phép sửa lên bill mới. |
| Mất kết nối trước khi gửi | Báo không kết nối được server. Hướng dẫn thu thủ công và nhập bù sau; bản nháp chưa gửi không được tính là bill đã lưu. |
| Timeout sau khi đã gửi lệnh ghi | Hiện “Chưa xác nhận kết quả”, giữ khóa của thao tác. Cho kiểm tra bill và gửi lại cùng khóa khi phù hợp. Không tự tạo bill nhập bù mới vì frontend chưa thấy phản hồi. |
| Tạo PDF lỗi | Giữ bill tạm trên màn hình, hiển thị lỗi và cho thử bấm In lại. |

Nút quan trọng có nhãn cụ thể, trạng thái không chỉ biểu thị bằng màu, điều hướng bàn phím và focus rõ. Hộp xác nhận tách, chốt hoặc hủy bill hiển thị bill/bàn, số tiền và hậu quả để người dùng kiểm tra. Bảng báo cáo có tiêu đề cột và dùng định dạng VND, thời gian Việt Nam; frontend chỉ định dạng, không tự gán ngày kinh doanh hay tính số doanh thu hiệu lực.

## 5. Nghiệm thu giao diện và việc còn mở

| Hạng mục | Ca nghiệm thu nối nguồn |
|---|---|
| Vai trò và chi nhánh | TC-01: thử truy cập trực tiếp URL trái quyền và xác minh API từ chối. |
| Bàn, bill tạm và bố cục hẹp | TC-02: mở bill, sửa số lượng, bỏ món và xem bản in; mô phỏng màn hình hẹp trên máy tính. |
| Tách và chốt đồng thời | TC-03–05, TC-14: hai phiên riêng trên cùng máy, gồm tách toàn bộ bị chặn và xem lại tổng sau xung đột. |
| Nhập bù, sửa/hủy và doanh thu qua đêm | TC-06–09, AT-03, AT-08: giờ khách vào, giờ thực thu, giờ nhập riêng và ngày kinh doanh hiển thị đúng. |
| Món tặng/lỗi và kho | TC-10–12, AT-06–07: từ chối món tặng giữ nguyên bill, duyệt thiếu kho áp đúng trên tồn hiện tại. |
| Báo cáo | TC-13, AT-09: báo cáo hai chi nhánh và tổng hợp từ bộ lọc đã chọn. |

**Cấu hình in đã xác nhận:** mở PDF 80 mm khi bấm In. Nếu xuất hoặc duyệt điều chỉnh làm tồn âm, giao diện báo thu ngân kiểm lại số tồn. Dữ liệu quản trị dùng bộ mẫu hiện tại; quyền và màn hình quản trị dữ liệu chính thức sẽ được chốt theo nhu cầu triển khai. Kết quả kiểm thử theo milestone nằm trong [Testing Strategy](TESTING-STRATEGY.md).
