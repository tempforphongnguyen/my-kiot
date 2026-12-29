# Kiot POS V1 | Tài liệu bàn giao

Tài liệu này gộp PRD, SRS, thiết kế hệ thống, ca kiểm thử, lộ trình và prompt triển khai. Các mục **Đề xuất** và **Cần xác nhận** chưa phải yêu cầu đã chốt.

## 1. PRD | Sản phẩm cần giải quyết vấn đề gì

Quán café/bar chưa sử dụng phần mềm bán hàng. Quy trình thủ công chi tiết và số liệu hiện trạng chưa được cung cấp. Quy trình mục tiêu là ghi món tại bàn, thêm món trong quá trình phục vụ, xuất bill tạm, thu tiền mặt và chốt bill. Một ca điển hình ở mỗi chi nhánh có 3 nhân viên và 1 thu ngân.

Ba mục tiêu kinh doanh là tính tiền nhanh và chính xác, xem doanh thu từ xa và kiểm soát chênh lệch tồn. Chủ quán và quản lý là người sử dụng báo cáo và duyệt nghiệp vụ. Thu ngân chịu trách nhiệm chốt giao dịch và phụ trách kho. Nhân viên ghi món và xuất bill tạm. Khách nhận bill tạm hoặc thanh toán tại quán.

| MoSCoW | Phạm vi |
|---|---|
| Must · Phải có | Web POS nhiều chi nhánh, phân quyền theo chi nhánh/ca, bán tại bàn, thêm món, bill tạm trên điện thoại và bản in, thanh toán tiền mặt, tách trước thanh toán, nhập bù, sửa/hủy có lịch sử, món tặng/món lỗi, nhập–xuất–kiểm kho, duyệt chênh lệch, báo cáo doanh thu và kho. |
| Should / Could · Có thể ưu tiên sau | Chưa chốt thêm tính năng trong V1. |
| Won’t · Để sau V1 | VNPAY và các hình thức thanh toán ngoài tiền mặt, tự đồng bộ bán hàng khi mất mạng, tự trừ kho từ bill hoặc công thức, chương trình khuyến mãi tự động, báo cáo lợi nhuận, thống kê độ đông theo số khách và mở rộng ngành. |

**Tiêu chí thành công:** bill tạm và bill đã chốt phản ánh đúng món, số lượng và số tiền; một giao dịch thực tế được tính doanh thu một lần; chủ quán xem được doanh thu từng chi nhánh và tổng hợp từ xa; các lần sửa bill, tặng món và điều chỉnh tồn đều tra cứu được. Chưa có ngưỡng thời gian thao tác hay mức giảm sai lệch định lượng.

## 2. SRS | Yêu cầu và quy tắc nghiệp vụ

| ID | Vai trò, nhu cầu và quy tắc |
|---|---|
| FR-01 | Nhân viên và thu ngân thao tác tại chi nhánh được phân ca. Quản lý xem nhiều chi nhánh trong phạm vi được cấp. Chủ quán xem từng chi nhánh và tổng hợp. Quyền nghiệp vụ kế thừa theo thứ tự Nhân viên → Thu ngân → Quản lý → Chủ quán trong phạm vi dữ liệu được cấp. Cấp có quyền duyệt được tự duyệt thao tác của mình. V1 có màn hình quản trị tài khoản. Sau 30 phút không thao tác, người dùng phải đăng nhập lại. |
| FR-02 | Nhân viên chọn bàn, ghi giờ khách vào, nhập, thêm, sửa số lượng và bỏ món trên bill mở. Nhân viên được hủy bill mở không còn món; lưu lịch sử và trả bàn về trống khi không còn bill mở khác. Bàn mặc định có một bill mở. Các chi nhánh dùng chung danh mục món và có thể đặt giá riêng. Bill tạm là màn hình xem món, số lượng và tổng tạm tính. Bấm In mới tạo và mở PDF khổ rộng 80 mm để xem và in. |
| FR-03 | Từ cấp thu ngân được tách bill trước thanh toán. Tạo bill mới cùng bàn, chuyển số lượng món đã chọn sang bill mới và lưu quan hệ với bill gốc. Bill gốc phải còn ít nhất một món. Tổng số lượng và tổng giá trị trước giảm trừ không đổi do thao tác tách. Bàn vẫn mở khi còn bill chưa xử lý, kể cả khi một bill đã chốt. |
| FR-04 | Từ cấp thu ngân chốt bill bằng tiền mặt, kể cả bill 0đ do các món đều được tặng. Bill 0đ vẫn giữ lịch sử phục vụ và không làm tăng doanh thu. Lưu thời điểm chốt và giờ khách vào riêng. Gửi lại cùng thao tác chốt không được ghi thêm giao dịch. |
| FR-05 | Nếu mất mạng hoàn toàn, quán thu tiền thủ công. Nếu đã có bill mở, thu ngân mở và chốt chính bill đó theo giờ thực thu. Nếu chưa có, tạo bill mới có số duy nhất được cấp tự động. Số tiền bill giấy và tổng do hệ thống tính phải trùng; nếu lệch thì không chốt. Lưu giờ thực thu, thời điểm nhập hệ thống và giờ khách vào nếu biết. Báo cáo dùng giờ thực thu. Điện thoại có thể xem dữ liệu đã lưu nếu kết nối được tới máy chủ. |
| FR-06 | Chỉ quản lý hoặc chủ quán được sửa hoặc hủy bill đã thanh toán. Lưu bản trước thay đổi, nội dung sau thay đổi, trạng thái, người thao tác, thời điểm, chênh lệch tiền và lý do dạng văn bản tự do. Doanh thu điều chỉnh vào ngày kinh doanh của lần chốt gốc, kể cả khi sửa vào hôm sau. V1 không tạo giao dịch hoàn hoặc thu thêm riêng. |
| FR-07 | Nhân viên được đánh dấu món tặng/món lỗi. Món tặng hiện trên bill với giá khách trả là 0 đồng, có lý do từ danh sách và ghi chú thêm. Ghi nhận việc làm lại hoặc đổi món nếu có. Quản lý/chủ quán có thể duyệt trước hoặc sau thanh toán. Từ chối trước chốt khôi phục đơn giá gốc đã lưu và thu ngân xác nhận lại tổng. Từ chối sau chốt chỉ lưu quyết định và lý do; sửa bill là thao tác riêng. |
| FR-08 | Thu ngân ghi nhận nhập/xuất kho và nhập số đếm thực tế cuối ngày. Hiển thị tồn ghi nhận gần nhất, số đếm và lý do điều chỉnh khi có chênh lệch. Khi quản lý/chủ quán duyệt, áp chênh lệch đã ghi lúc đếm lên tồn hiện tại. Nếu xuất kho hoặc điều chỉnh làm tồn âm, chặn thao tác và báo thu ngân kiểm lại. Chai/lon theo dõi theo đơn vị hàng; nguyên liệu xuất thủ công. Bill và món tặng không sinh phiếu xuất tự động. |
| FR-09 | Báo cáo doanh thu theo giờ trong ngày kinh doanh, theo ngày kinh doanh trong tháng và theo tháng trong năm. Dùng thời điểm chốt hoặc thực thu của bill nhập bù. Các chi nhánh ở Việt Nam; kết ca lúc 01:30 hôm sau và bill lúc 01:30 thuộc ngày kinh doanh bắt đầu hôm trước. Xử lý giao dịch ngoài ca không thuộc V1. Giá trị hiệu lực của bill sau sửa được ghi về ngày chốt gốc. |
| FR-10 | Báo cáo nhập–xuất–tồn theo chi nhánh; dữ liệu kiểm kho có thể truy lại từ lần đếm đến quyết định duyệt. Theo dõi món tặng và kết quả duyệt để phục vụ đối chiếu. |

### Yêu cầu chất lượng

- **Tính nhất quán:** Tách bill, chốt bill, sửa/hủy và áp dụng điều chỉnh tồn phải lưu trọn vẹn mỗi thao tác. Hai yêu cầu đồng thời không được làm mất món hoặc ghi trùng giao dịch. Cảnh báo người thao tác khi dữ liệu đã thay đổi và cho tải lại.
- **Phân quyền:** Kiểm tra vai trò và phạm vi chi nhánh ở máy chủ cho cả đọc và ghi. Dữ liệu báo cáo và lịch sử thao tác tuân theo cùng phạm vi.
- **Truy vết:** Giữ phiên bản bill đã chốt trước khi sửa/hủy, các lần duyệt và người thực hiện. Tách thời điểm nghiệp vụ khỏi thời điểm nhập dữ liệu.
- **Thiết bị:** Web dùng được trên máy quầy và điện thoại. Lỗi in vẫn cho mở bill tạm trên màn hình. Khi không có mạng, người dùng dùng quy trình thủ công rồi nhập bù.
- **Cần xác nhận:** Mục tiêu tải và tốc độ, danh sách thiết bị/máy in hỗ trợ, thời gian lưu lịch sử và yêu cầu sao lưu/khôi phục.

## 3. Thiết kế hệ thống

### Quyền theo thao tác

| Thao tác | Nhân viên | Thu ngân | Quản lý | Chủ quán |
|---|---|---|---|---|
| Nhập/thêm món, mở hoặc in bill tạm | Có | Có | Có | Có |
| Tách bill trước thanh toán, chốt tiền mặt, nhập bù | | Có | Có | Có |
| Ghi nhập/xuất và đếm kho | | Có | Có | Có |
| Sửa/hủy bill đã chốt, duyệt món tặng và điều chỉnh tồn | | | Có | Có |
| Xem báo cáo quản trị | | | Chi nhánh được cấp | Từng chi nhánh và tổng hợp |

Các quyền trong bảng chịu ràng buộc chi nhánh. Quyền nhập/thêm món của nhân viên bao gồm sửa số lượng, bỏ món và đánh dấu món tặng/món lỗi; quyền sửa bill đã chốt vẫn thuộc quản lý/chủ quán.

### Màn hình và luồng chính

| Màn hình | Hành vi chính |
|---|---|
| Đăng nhập / chọn chi nhánh | Mở chi nhánh được phép theo vai trò và ca. |
| Sơ đồ bàn / nhập món | Chọn bàn, ghi giờ khách vào, chọn món, thêm món, ghi nhận tình huống món lỗi hoặc món tặng. |
| Bill tạm / thanh toán | Xem hoặc in bill tạm, tách nếu đủ quyền, chốt tiền mặt theo từng bill. |
| Tra cứu bill / nhập bù | Chốt chính bill cũ còn mở theo giờ thực thu; tạo bill mới nếu chưa có. Tra cứu lịch sử, giờ khách vào và giờ thực thu, sửa/hủy theo quyền. |
| Kho / kiểm kho | Nhập, xuất, xem tồn ghi nhận, nhập kiểm đếm và gửi điều chỉnh khi chênh lệch. |
| Danh sách cần duyệt | Duyệt món tặng và điều chỉnh kho, xem dấu vết quyết định. |
| Báo cáo | Chọn chi nhánh và khoảng thời gian. Xem doanh thu, nhập–xuất–tồn và thông tin đối chiếu món tặng. |
| Quản trị tài khoản | Quản lý tạo, khóa và đặt lại mật khẩu cho nhân viên/thu ngân thuộc chi nhánh mình phụ trách. Mật khẩu tạm phải đổi khi đăng nhập lần đầu. |

**Luồng bán thường:** Nhân viên chọn bàn → mở bill → nhập/thêm món → hiển thị bill tạm → thu ngân kiểm tra và chốt tiền mặt → hệ thống cập nhật báo cáo và đóng bàn khi không còn bill mở.

**Luồng tách:** Thu ngân chọn món và số lượng → hệ thống kiểm tra bill còn mở và số lượng hợp lệ → lưu bill mới và cập nhật bill gốc trong cùng thao tác → chốt riêng từng bill.

**Luồng kiểm kho:** Thu ngân ghi số đếm và lý do → hệ thống đối chiếu với tồn đã ghi nhận → quản lý/chủ quán duyệt nếu có điều chỉnh → lưu số liệu và người duyệt. Đề xuất áp dụng điều chỉnh sau khi duyệt và giữ số đếm chờ duyệt riêng.

### Mô hình dữ liệu logic · Đề xuất

```mermaid
erDiagram
    CHI_NHANH ||--o{ BAN : co
    CHI_NHANH ||--o{ CA_LAM : co
    TAI_KHOAN ||--o{ PHAN_CA : duoc_phan
    CA_LAM ||--o{ PHAN_CA : gom
    TAI_KHOAN ||--o{ PHAM_VI_CHI_NHANH : duoc_cap
    CHI_NHANH ||--o{ PHAM_VI_CHI_NHANH : gioi_han
    BAN ||--o{ BILL : phuc_vu
    BILL o|--o{ BILL : tach_tu
    BILL ||--o{ DONG_MON : gom
    MON ||--o{ DONG_MON : duoc_chon
    BILL ||--o{ THANH_TOAN : ghi_nhan
    BILL ||--o{ LICH_SU_BILL : luu_phien_ban
    DONG_MON ||--o{ XU_LY_MON : ghi_nhan
    CHI_NHANH ||--o{ PHIEU_KHO : lap
    PHIEU_KHO ||--o{ DONG_KHO : gom
    MAT_HANG_KHO ||--o{ DONG_KHO : phat_sinh
```

- **Bill và dòng món:** lưu trạng thái mở/đã chốt/đã hủy, giờ khách vào, thời điểm chốt, ngày kinh doanh, tham chiếu bill gốc nếu tách, món, đơn giá và số lượng tại thời điểm giao dịch.
- **Thanh toán và lịch sử:** lưu số tiền, người ghi nhận, giờ thực thu và giờ nhập hệ thống; bản trước/sau, khoản chênh lệch và lý do. Bill nhập bù dùng giờ thực thu làm thời điểm chốt nghiệp vụ.
- **Xử lý món:** lưu lý do tặng, ghi chú, món lỗi, thông tin làm lại/thay thế và quyết định duyệt. Việc tặng món và điều chỉnh kho có dấu vết riêng.
- **Phiếu kho:** lưu loại nhập/xuất/kiểm, chi nhánh, mặt hàng, số lượng, tồn ghi nhận, số đếm, lý do và phê duyệt khi cần. Không tạo liên kết nghiệp vụ bắt buộc từ dòng bill sang phiếu kho.

### Tích hợp và xử lý lỗi

V1 mở bill tạm trên trình duyệt và chỉ tạo PDF 80 mm khi bấm In. PDF mở để xem và in. Giao thức máy in chuyên dụng chưa chốt. VNPAY nằm ở đợt sau; thông tin kết nối được cấu hình qua nơi lưu bí mật của môi trường triển khai.

| Tình huống | Phản hồi |
|---|---|
| Hết mạng hoặc chưa biết thao tác đã lưu chưa | Cho biết chưa xác nhận được kết quả. Khi có kết nối, tra lại bill trước khi gửi lại; thao tác chốt lưu một lần. |
| Hết giấy hoặc máy in ngừng hoạt động | Cho xem bill tạm trên điện thoại có kết nối. |
| Bill đổi khi đang thao tác | Cảnh báo và yêu cầu tải lại, giữ nguyên dữ liệu đã lưu. |
| Bill đã chốt hoặc quá số lượng khi tách | Chặn tách và nêu lý do; bill gốc giữ nguyên. |
| Không đủ quyền hoặc sai chi nhánh | Từ chối thao tác; không trả về nội dung của chi nhánh đó. |
| Kiểm đếm chênh lệch | Hiển thị phần cần duyệt; giữ dấu vết số đếm, lý do và quyết định. |

## 4. Ca kiểm thử nghiệm thu

Đây là kịch bản kiểm thử bàn giao; kết quả cần được xác minh trên phần mềm sau khi triển khai.

| ID | Yêu cầu | Kịch bản | Kết quả mong đợi |
|---|---|---|---|
| TC-01 | FR-01 | Nhân viên ca chi nhánh A mở hoặc gửi thao tác cho bill của B. | Bị từ chối từ máy chủ. Quản lý có quyền A+B xem được cả hai; chủ quán xem từng chi nhánh và tổng hợp. |
| TC-02 | FR-02 | Ghi giờ khách vào, thêm món, mở bill tạm rồi bấm In. | Mở bill tạm chỉ hiện màn hình. Bấm In mới tạo PDF cùng món, số lượng và tổng; bill vẫn mở. |
| TC-03 | FR-03 | Thu ngân tách một trong ba chai sang bill mới rồi chốt một bill trước. | Bill gốc còn hai chai, bill mới có một chai; tổng số lượng và giá trị được bảo toàn. Bàn còn mở đến khi chốt hết. |
| TC-04 | FR-03 | Nhân viên thử tách; thu ngân thử tách bill đã chốt, chuyển quá số lượng hoặc chuyển hết món khỏi bill gốc. | Các thao tác bị chặn; dữ liệu không đổi. |
| TC-05 | FR-04 | Hai yêu cầu chốt tiền mặt gửi gần đồng thời cho một bill. | Chỉ một giao dịch thu có hiệu lực và doanh thu chỉ tăng một lần. |
| TC-06 | FR-05, FR-09 | Thu tiền thủ công 01:30 ngày 16, nhập bù lúc 09:00 ngày 16 trên bill đang mở. | Bill cũ được chốt, giữ số bill; lưu hai mốc riêng; doanh thu thuộc ngày kinh doanh 15. |
| TC-07 | FR-05 | Thu tiền thủ công khi chưa có bill trên hệ thống, rồi tạo bill nhập bù. | Tạo và chốt một bill, có giờ thực thu và giờ nhập; ghi được giờ khách vào nếu biết. |
| TC-08 | FR-06, FR-09 | Bill ngày 15 thu 200.000đ. Ngày 16 quản lý sửa thành 150.000đ và ghi lý do. | Tra được bản 200.000đ, bản 150.000đ và chênh lệch 50.000đ; doanh thu ngày kinh doanh 15 giảm 50.000đ. |
| TC-09 | FR-06 | Thu ngân thử hủy bill đã thanh toán. Sau đó chủ quán hủy kèm lý do. | Thu ngân bị chặn; bill hủy còn tra được trạng thái và nội dung gốc; báo cáo phản ánh việc hủy đúng một lần. |
| TC-10 | FR-07 | Ghi lon tặng giá 0 đồng do phục vụ chậm và ghi món khác phải làm lại. Quản lý duyệt món tặng sau khi đã chốt. | Lưu lý do, món lỗi và cách xử lý; lưu người duyệt; tiền khách trả không tăng; không tự sinh xuất kho. |
| TC-11 | FR-08, FR-10 | Thu ngân ghi nhập và xuất thủ công, sau đó đếm thiếu 1 lon so với tồn ghi nhận và gửi lý do. | Giữ riêng số đếm và điều chỉnh chờ duyệt. Sau khi quản lý duyệt, tồn áp dụng đúng một lần và có lịch sử. |
| TC-12 | FR-01, FR-08 | Quản lý tự lập và duyệt điều chỉnh tồn ở chi nhánh thuộc phạm vi được cấp. | Chấp nhận; lịch sử thể hiện riêng hành động lập và duyệt, dù cùng một người. |
| TC-13 | FR-09 | Lập dữ liệu hai chi nhánh qua ca đêm và qua ranh giới tháng. So sánh báo cáo giờ, ngày, tháng và tổng hợp. | Dữ liệu gộp theo ngày kinh doanh. Tổng hợp bằng tổng các chi nhánh trong bộ lọc. |
| TC-14 | FR-02, FR-04 | Một nhân viên thêm món khi thu ngân đang chốt bill phiên bản cũ. | Một thao tác nhận cảnh báo dữ liệu thay đổi; bill chốt không bỏ sót món đã được lưu trước khi chốt. |

## 5. Lộ trình phát triển đề xuất

1. **Nền tảng vận hành:** Đăng nhập, chi nhánh, vai trò, phân ca, danh mục món và bàn. Xác minh việc cô lập dữ liệu giữa các chi nhánh.
2. **Bán hàng đầu cuối:** Từ chọn bàn đến chốt tiền mặt. Bổ sung bản in, giao diện điện thoại, tách bill và xử lý thao tác đồng thời. Chạy thử với một ca gồm 3 nhân viên và 1 thu ngân.
3. **Ngoại lệ và truy vết:** Nhập bù, sửa/hủy bill đã chốt, món tặng, món lỗi và duyệt. Xác minh dữ liệu doanh thu qua ca đêm và sau sửa/hủy.
4. **Kho và báo cáo:** Nhập–xuất–kiểm kho, duyệt điều chỉnh, báo cáo kho và doanh thu theo từng chi nhánh/tổng hợp. Chạy nghiệm thu cả hai chi nhánh trở lên.
5. **Thử nghiệm tại quán:** Chốt thiết bị hỗ trợ, thử mất mạng/mất in, và đo thời gian lập bill tạm cùng các lỗi thực tế để xác định mục tiêu cải tiến.

### Quyết định M6 đã duyệt

- Chủ quán tạo món chung, đổi tên và ngừng hoặc bật lại món. Quản lý chỉnh giá, bật/tắt bán và quản trị bàn tại chi nhánh phụ trách. Chủ quán có quyền ở mọi chi nhánh.
- Chỉ ngừng bàn khi không còn bill mở, kể cả bill tách. Ngừng bàn và mở bill dùng chung khóa; lịch sử vẫn tra được.
- Nhập bù trên bill đang mở giữ đơn giá đã lưu. Bill nhập bù mới phải dùng giá tại giờ thực thu. Nếu thiếu lịch sử, báo không đủ dữ liệu giá; nếu tiền giấy khác tổng, chặn chốt.

### Quyết định M7 đã duyệt

- Chủ quán tạo mặt hàng kho chung và sửa tên. Quản lý bật theo dõi tại chi nhánh phụ trách; Chủ quán có quyền ở mọi chi nhánh. Tồn bắt đầu bằng 0. Chai/lon dùng số nguyên, nguyên liệu được khai báo cho phép số lẻ khi tạo mặt hàng.
- Thu ngân trở lên ghi một phiếu kiểm nhiều mặt hàng. Chặn dòng lệch mới khi mặt hàng còn dòng chờ tại cùng chi nhánh. Giữ các dòng cũ và yêu cầu từ chối dòng trùng có lý do trước khi duyệt dòng còn lại.
- Quản lý và Chủ quán mở sổ kho từ báo cáo trong phạm vi được cấp, rồi mở phiếu nguồn của biến động điều chỉnh để xem người ghi, người duyệt, thời điểm và lý do.

### Quyết định còn mở trước khi triển khai phần liên quan

| Điểm cần chốt | Ảnh hưởng |
|---|---|
| Giao dịch ngoài ca | Đã chốt ngoài phạm vi V1. Chi nhánh ở Việt Nam và kết ca lúc 01:30. |
| Có hỗ trợ giảm giá ngoài món tặng không | Phân quyền giao diện và máy chủ. Sửa số lượng, bỏ món hoặc đánh dấu tặng/lỗi trên bill mở đã được xác nhận cho nhân viên. |
| Khoản chênh lệch khi sửa/hủy bill | Đã chốt lưu chênh lệch và lý do. V1 không lập giao dịch hoàn/thu thêm riêng. |
| Món tặng bị từ chối sau thanh toán | Đã chốt giữ nguyên bill, lưu quyết định và lý do. Nếu cần đổi số tiền, quản lý/chủ quán dùng luồng sửa bill riêng. |
| Mở bill cũ khi nhập bù | Đã chốt thu ngân chốt chính bill cũ theo giờ thực thu. |
| Phiếu nhập/xuất giữa lúc đếm và lúc duyệt | Đã chốt áp chênh lệch tại lúc đếm lên tồn lúc duyệt. Ví dụ 28 → đếm 27 → nhập thêm 10 → duyệt thiếu 1 → tồn 37. |
| Thiết bị in, quy cách bill, quản trị tài khoản và vận hành sao lưu | Điều kiện nghiệm thu triển khai thực tế. |

## 6. Prompt dành cho AI Coding Agent

> Bạn triển khai Kiot POS V1 cho quán café/bar nhiều chi nhánh. Bộ tài liệu nằm trong `docs/` tính từ thư mục gốc dự án. Dùng `docs/Kiot-POS-V1-Handoff.md` làm tài liệu yêu cầu, xem `docs/IMPLEMENTATION-PLAN.md` để chọn milestone và liên kết thay đổi với mã FR/TC. Tôn trọng các mục được ghi là Đề xuất hoặc Cần xác nhận. Khi gặp quyết định còn mở, nêu ảnh hưởng, làm các phần độc lập và hỏi người phụ trách trước khi khóa hành vi liên quan.
>
> Kiểm tra workspace và đề xuất kiến trúc phù hợp với ứng dụng web có nhiều thiết bị cùng thao tác. Trình bày cách kiểm tra quyền tại máy chủ, tách dữ liệu theo chi nhánh, bảo toàn lịch sử bill, xử lý chốt trùng và xác định ngày kinh doanh. Nếu chưa có quyết định công nghệ, trình bày lựa chọn và lý do trước khi thiết lập dự án.
>
> Triển khai theo lộ trình từ luồng bán tại bàn đến ngoại lệ, kho và báo cáo. Chỉ chấp nhận tiền mặt trong V1. Với bill nhập bù, giữ giờ thực thu tách khỏi giờ nhập. Doanh thu nhóm theo ngày kinh doanh của lần chốt, kể cả khi có chỉnh sửa sau. Khi tách bill, chỉ thu ngân trở lên được thao tác trước thanh toán; giữ tổng số lượng, giá trị và liên kết bill gốc. Kho cập nhật từ phiếu kho và kiểm đếm, không tự sinh xuất kho từ bill. Khi sửa hoặc hủy bill đã chốt, lưu đầy đủ phiên bản, chênh lệch, lý do và người thao tác.
>
> Chạy các ca nghiệm thu liên quan sau mỗi chặng. Khi bàn giao, cung cấp hướng dẫn chạy, dữ liệu mẫu có tối thiểu hai chi nhánh, kết quả kiểm thử và các hành vi còn chờ quyết định.
