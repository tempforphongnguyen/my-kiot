# Kiot POS V1 · System Architecture

**Phase 2 · Đã duyệt stack và phạm vi thử nghiệm local.** Nguồn nghiệp vụ: [Handoff V1](Kiot-POS-V1-Handoff.md) và [Technical Requirements](TECHNICAL-REQUIREMENTS.md). Trạng thái từng quyết định nằm trong [ADR](ADR.md). Chi tiết Phase 3 nằm trong [Backend Design](BACKEND-DESIGN.md).

## 1. Kiến trúc và phạm vi

Một ứng dụng React/TypeScript gửi yêu cầu REST tới một backend Rust Modular Monolith. **Modular Monolith** là một backend triển khai chung, với các module có trách nhiệm và phần dữ liệu rõ ràng. Stack đã duyệt gồm Axum, Tokio, SQLx, PostgreSQL và Docker Compose. Môi trường đầu tiên phục vụ duyệt và kiểm thử trên máy tính local. Mô hình quyền và truy cập báo cáo nhiều chi nhánh được thử bằng dữ liệu mẫu.

**Trong hệ thống:** Web bán hàng, bill, tiền mặt, nhập bù, kho, duyệt, audit, báo cáo theo quyền. **Bên ngoài:** Trình duyệt và máy in của người dùng, quy trình thu thủ công khi không kết nối. Cloud là đợt triển khai sau; VNPAY, tự đồng bộ offline và liên kết bill với xuất kho tự động ngoài V1.

### C4 · Context

```mermaid
flowchart LR
    E[Nhân viên] -->|Ghi món, xem bill tạm| P[Kiot POS V1]
    C[Thu ngân] -->|Chốt tiền mặt, nhập bù, kiểm kho| P
    M[Quản lý và chủ quán] -->|Duyệt, điều chỉnh, xem báo cáo| P
    C -.->|Thu ngoài hệ thống khi mất mạng| O[Quy trình thu thủ công]
    P -->|Trang in bill tạm qua trình duyệt| I[Máy in tại quầy]
```

### C4 · Container

```mermaid
flowchart LR
    U[Thiết bị người dùng] --> W
    subgraph POS[Kiot POS]
      W[Web UI · React và TypeScript trong trình duyệt]
      A[Ứng dụng · Rust Modular Monolith]
      D[(PostgreSQL · dữ liệu giao dịch)]
      A -->|Phân phối bản build web| W
      W -->|REST JSON cùng origin| A
      A -->|SQL qua kết nối nội bộ| D
    end
```

## 2. Thành phần và trách nhiệm

| Module nghiệp vụ | Cụm triển khai đề xuất | Trách nhiệm và truy xuất |
|---|---|---|
| Authentication, User Management | Identity & Access | Đăng nhập, phiên, người dùng, vai trò, phạm vi chi nhánh. Máy chủ xác minh mỗi yêu cầu. FR-01. |
| Branch Management, Shift Management | Operations | Chi nhánh, phân ca và ngữ cảnh ngày kinh doanh. V1 dùng dữ liệu cấu hình để phục vụ bán hàng; chưa mở rộng sang chấm công hoặc tính lương. FR-01, FR-09. |
| Table Management, Menu Management | Operations | Danh mục bàn và menu. Trạng thái phục vụ của bàn do Bill đang mở quyết định; Bill giữ tên/giá món tại thời điểm ghi để lịch sử ổn định. FR-02, FR-03. |
| Order Management, Billing, Cash Payment | Sales | Dùng bill mở cho cả nhập món và tính tiền. Sales sở hữu dòng món, tách, chốt tiền mặt, bill nhập bù, sửa/hủy, lịch sử bill và ghi nhận món lỗi/tặng. Thiết kế này tránh tạo hai bản danh sách món cần đồng bộ. FR-02–FR-07. |
| Inventory | Inventory | Danh mục tồn, nhập/xuất thủ công, kiểm đếm, chênh lệch và điều chỉnh tồn. FR-08, FR-10. |
| Approval | Phê duyệt ở Sales và Inventory | API/UI có thể trình bày chung danh sách cần duyệt. Mỗi cụm sở hữu chuyển trạng thái và thay đổi dữ liệu của mình. Lưu người lập, người duyệt, kết quả và thời điểm. FR-01, FR-07, FR-08. |
| Reporting | Reporting | Đọc bill hiệu lực, dữ liệu kho và trạng thái duyệt để làm báo cáo; lọc theo phạm vi được cấp. FR-09, FR-10. |
| Audit Log | Audit | Giao diện ghi dấu vết dùng chung. Sự kiện nghiệp vụ quan trọng ghi cùng transaction với thay đổi. Lịch sử phiên bản bill thuộc Sales; audit ghi ai đã làm gì, với đối tượng nào và khi nào. FR-06–FR-08. |

Danh mục quản trị tài khoản, chi nhánh, ca, bàn, món và kho có thể được tạo bằng dữ liệu mẫu trong local. Màn hình quản trị đầy đủ phụ thuộc quyền và nhu cầu quán xác nhận. Các cụm là ranh giới trong mã nguồn; chưa cần crate riêng cho từng module.

### Component · Backend

```mermaid
flowchart TB
    H[HTTP · route, DTO, lỗi]
    I[Identity và Access]
    O[Operations]
    S[Sales · bill, tiền mặt, duyệt món]
    K[Inventory · kiểm đếm và duyệt kho]
    R[Reporting · truy vấn đọc]
    L[Audit · ghi dấu vết]
    D[(PostgreSQL)]
    H --> I
    H --> O
    H --> S
    H --> K
    H --> R
    S -->|Kiểm tra bàn, món, ca| O
    S --> L
    K --> L
    O --> D
    I --> D
    S --> D
    K --> D
    R -->|Truy vấn đọc được định nghĩa rõ| D
    L --> D
```

### Lớp ứng dụng

1. **HTTP/Presentation:** Giải mã request, xác thực phiên, chuyển dữ liệu qua DTO (kiểu dữ liệu vào/ra), trả lỗi nhất quán. Quyền theo đối tượng được kiểm tra trong nghiệp vụ trước khi đọc/ghi.
2. **Application:** Điều phối use case, xác minh vai trò/chi nhánh, xác định phạm vi transaction và xử lý yêu cầu gửi lại.
3. **Domain:** Luật về bill mở, tách món, thanh toán, ngày kinh doanh và duyệt kho. Giữ các quy tắc có thể kiểm thử riêng với HTTP và CSDL.
4. **Persistence/Infrastructure:** SQL, repository theo nhu cầu dữ liệu, migration, phiên, log và cấu hình môi trường. Module tác nghiệp chỉ sửa dữ liệu thuộc trách nhiệm của nó; Reporting có hợp đồng truy vấn đọc chéo module.

## 3. Nguyên tắc frontend, backend và database

- **Frontend:** Tổ chức theo feature (bán tại bàn, thanh toán, kho, duyệt, báo cáo). Dữ liệu từ máy chủ được nạp qua API và làm mới sau ghi. Form và trạng thái tạm dùng React state; nhánh đang xem có thể lấy từ route/context. Giao diện quyền theo vai trò để thuận thao tác, còn quyết định cho phép đọc/ghi ở backend. Bản local dùng hai phiên trình duyệt độc lập trên cùng máy để thử nhân viên và thu ngân cùng thao tác.
- **Giao tiếp:** REST JSON và OpenAPI cho hợp đồng React–Rust. Bản build web và API cùng origin (cùng địa chỉ web) để triển khai local đơn giản. Lúc phát triển có thể dùng Vite proxy tới backend. Trạng thái bill lấy từ server khi mở lại hoặc sau ghi; dùng làm mới định kỳ có giới hạn nếu thử nghiệm cho thấy cần. WebSocket, hàng đợi và cache riêng chưa có nhu cầu xác nhận.
- **Lưu trữ:** PostgreSQL dùng chung; bản ghi nghiệp vụ có phạm vi chi nhánh và quan hệ ngăn nối sai chi nhánh. Dùng transaction và ràng buộc CSDL cho thao tác quan trọng; dùng số nguyên VND hoặc kiểu thập phân chính xác. Reporting đọc từ dữ liệu đã commit, với chỉ mục theo chi nhánh và kỳ báo cáo được cụ thể hóa ở Phase 5.

| Tình huống | Cơ chế đề xuất | FR / kiểm thử |
|---|---|---|
| Hai phiên chốt, thêm món lúc chốt hoặc tách đồng thời | Kiểm tra phiên bản bill và trạng thái trong transaction; serial hóa ghi trên bill liên quan bằng cơ chế cập nhật có điều kiện hoặc khóa hàng. Áp dụng ràng buộc bảo vệ một giao dịch thu có hiệu lực. UI báo phiên bản cũ và tải lại. | FR-03, FR-04; TC-03–05, TC-14 |
| Mất phản hồi, gửi lại hoặc nhập bù | Khóa idempotency nhận diện lần gửi lại cùng thao tác. Nếu có bill mở, chốt chính bill đó; nếu chưa có, tạo bill với số duy nhất. Ghi nhận thu cùng transaction. Hai lần tạo bill độc lập vẫn có thể nhập nhầm cùng một lần thu tay. | FR-04, FR-05; TC-06–07, AT-03–04 |
| Báo cáo qua đêm, sửa/hủy | Lưu thời điểm chuẩn, diễn giải theo giờ Việt Nam, xác định ngày kinh doanh gốc từ giờ chốt hoặc thực thu. Bill 01:30 thuộc hôm trước. Bản điều chỉnh chỉ cập nhật doanh thu hiệu lực và lưu lịch sử, chênh lệch và lý do. | FR-06, FR-09; TC-08–09, TC-13, AT-08 |
| Duyệt thiếu kho sau khi đã nhập hàng | Giữ số ghi nhận lúc đếm, số đếm và chênh lệch. Duyệt một lần trong transaction và áp chênh lệch lên tồn hiện tại. Ví dụ 28 → đếm 27 → nhập 10 → duyệt −1 → tồn 37. | FR-08, FR-10; TC-11, AT-07 |

Các quyết định về giao dịch cập nhật, ràng buộc vật lý, dạng lỗi và thời gian giữ khóa idempotency sẽ được cụ thể hóa ở Phase 3, 5 và 6.

## 4. Deployment · Local để duyệt và kiểm thử

```mermaid
flowchart LR
    B[Trình duyệt trên máy local] -->|Cổng ứng dụng trên localhost| A
    subgraph M[Máy chạy Docker Compose]
      subgraph N[Mạng Compose]
        A[Container app · Rust API và React build]
        D[(Container PostgreSQL)]
        A -->|Kết nối nội bộ| D
      end
      V[(Named volume · dữ liệu local)]
      D --- V
    end
```

- **Môi trường duyệt đã chốt:** Chỉ mở cổng ứng dụng trên `localhost`; PostgreSQL chỉ dùng trong mạng Compose. Dữ liệu local giữ trong named volume. Dữ liệu mẫu có hai chi nhánh, bốn vai trò, bàn, menu và tồn đầu kỳ. Dùng các hồ sơ trình duyệt riêng trên cùng máy để thử thao tác đồng thời. [Docker Compose](https://docs.docker.com/compose/), [Networking in Compose](https://docs.docker.com/compose/how-tos/networking/).
- **Yêu cầu dùng điện thoại trong V1:** Giữ thiết kế web responsive. Bản duyệt local có thể kiểm tra kích thước màn hình bằng công cụ trình duyệt; kiểm thử thiết bị thật và truy cập ngoài máy local thuộc đợt triển khai sau.
- **Đợt cloud sau:** Giữ hợp đồng HTTP và mô hình dữ liệu; lựa chọn hosting, HTTPS, quản lý secrets và phục hồi theo nhu cầu thực tế. Chưa chọn nhà cung cấp. Named volume phục vụ thử nghiệm local; chính sách sao lưu và khôi phục là quyết định riêng trước khi dùng dữ liệu thật.

## 5. Điều kiện chuyển Phase 3

Kiến trúc đã đối chiếu FR-01–FR-10; stack và quy mô local đã được duyệt. Xem [Technical Requirements](TECHNICAL-REQUIREMENTS.md), [Backend Design](BACKEND-DESIGN.md), [Frontend Design](FRONTEND-DESIGN.md) và [Database Design](DATABASE-DESIGN.md) cho các pha tiếp theo.
