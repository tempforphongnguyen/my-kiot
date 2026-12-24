# Kiot POS V1 · System Behavior

**Phase 8 · Thiết kế luồng nghiệp vụ.** Dùng [Handoff](Kiot-POS-V1-Handoff.md) làm nguồn, [OpenAPI](OPENAPI.json) làm hợp đồng giao tiếp, [Database](DATABASE-DESIGN.md) cho cấu trúc dữ liệu và [Security](SECURITY-DESIGN.md) cho quyền/phiên. Sơ đồ biểu diễn hành vi dự kiến; chưa có kết quả chạy phần mềm.

## 1. Data Flow Diagram · DFD mức 1

```mermaid
flowchart LR
    E[Nhân viên] -->|Mở bàn, ghi món, bill tạm| S((Bán hàng))
    C[Thu ngân] -->|Chốt, tách, nhập bù| S
    C -->|Phiếu nhập xuất, số đếm| I((Kho))
    M[Quản lý / Chủ quán] -->|Quyết định tặng món, sửa/hủy bill| S
    M -->|Quyết định chênh lệch kho| I
    M -->|Phạm vi quản trị tài khoản| A((Tài khoản và phiên))
    A <--> U[(Tài khoản, chi nhánh, ca, phiên)]
    U -.->|Quyền và phạm vi| S
    U -.->|Quyền và phạm vi| I
    U -.->|Quyền và phạm vi| R
    S <--> B[(Bill, khoản thu, lịch sử, món tặng)]
    I <--> K[(Tồn, sổ kho, phiếu kiểm)]
    B -->|Bill hiệu lực theo ngày kinh doanh| R((Báo cáo))
    K -->|Nhập, xuất, điều chỉnh, tồn| R
    R -->|Doanh thu, tồn, đối chiếu món tặng| M
    S --> D[(Audit)]
    I --> D
    A --> D
```

Quan hệ dữ liệu vật lý xem ERD trong [Database Design](DATABASE-DESIGN.md). Kho chỉ nhận thao tác nhập, xuất và điều chỉnh riêng. Luồng bán và tặng món cung cấp dữ liệu đối chiếu cho báo cáo, không tự tạo biến động kho.

## 2. Vòng đời bill và trạng thái bàn

```mermaid
stateDiagram-v2
    state "Đang mở" as Open
    state "Đã chốt" as Paid
    state "Đã hủy khi chưa thu" as VoidOpen
    state "Đã hủy sau chốt" as Cancelled
    [*] --> Open: Nhân viên mở bill cho bàn
    [*] --> Paid: Thu ngân nhập bù khi chưa có bill
    Open --> Open: Thêm, sửa, bỏ món hoặc đánh dấu tặng/lỗi
    Open --> Open: Thu ngân tách và tạo bill con đang mở
    Open --> VoidOpen: Nhân viên hủy bill không còn món
    Open --> Paid: Chốt tiền mặt kể cả 0đ hoặc nhập bù bill cũ
    Paid --> Paid: Quản lý/chủ quán sửa và lưu lịch sử
    Paid --> Cancelled: Quản lý/chủ quán hủy và lưu lịch sử
```

- **Bàn trống** khi không còn bill mở; **đang phục vụ** khi còn ít nhất một bill mở. Mặc định thao tác mở bàn tái sử dụng bill đang có hoặc mở một bill mới. Tách là nghiệp vụ tạo thêm bill mở cho cùng bàn. Chốt riêng một bill không đóng bàn khi bill khác còn mở.
- **Xem bill tạm / xuất PDF** là thao tác đọc, không đổi trạng thái. Bấm In mở PDF 80 mm theo phiên bản đã xem; nếu bill đã đổi, tải lại bản mới trước khi xuất.
- **Duyệt món tặng** có trạng thái riêng, kể cả sau chốt. **Bill đã hủy** vẫn giữ khoản thu gốc, các phiên bản và ngày kinh doanh. Báo cáo dùng giá trị hiệu lực của bill đã hủy là 0; việc thực chi hoàn không thuộc luồng này.
- **Hủy bill trống:** Sau khi bỏ món cuối, nhân viên được hủy bill đang mở. Lưu dấu vết, không tạo khoản thu; bàn trống nếu không còn bill mở khác. Hủy khi chưa thu và hủy sau chốt có lịch sử và quyền khác nhau.
- **Bill 0đ:** Thu ngân được chốt và hệ thống giữ lịch sử. Bill 0đ có món; bill không còn món theo luồng hủy bill trống.

## 3. Activity Diagram · Bán tại bàn và nhập bù

```mermaid
flowchart TD
    A[Nhân viên chọn bàn] --> B{Có bill đang mở?}
    B -->|Có| C[Mở bill hiện tại]
    B -->|Chưa| D[Tạo bill mở]
    C --> E[Thêm/sửa/bỏ món hoặc ghi tặng/lỗi]
    D --> E
    E --> F[Hiển thị bill tạm]
    F -->|Bấm In| P[Mở PDF 80 mm]
    P --> G[Thu ngân kiểm tra bill]
    F --> G
    G -->|Cần tách| T[Tách trước chốt, bill gốc còn món]
    T --> G
    G --> H{Kết nối tới hệ thống?}
    H -->|Có| J[Xác nhận số tiền và chốt]
    H -->|Không| L[Thu tiền thủ công và giữ giờ thực thu]
    L --> M{Khi có mạng, có bill mở cũ?}
    M -->|Có| N[Mở và chốt chính bill đó theo giờ thực thu]
    M -->|Không| O[Tạo bill mới và chốt theo giờ thực thu]
    N -->|Số tiền khớp| Q[Doanh thu vào ngày kinh doanh gốc]
    O -->|Số tiền khớp| Q
    N -->|Số tiền lệch| X[Chặn chốt và yêu cầu đối chiếu]
    O -->|Số tiền lệch| X
    J --> Q
    Q --> R{Bàn còn bill mở?}
    R -->|Có| S[Giữ bàn đang phục vụ]
    R -->|Không| U[Bàn trống]
```

### Tình huống và tiêu chí hành vi

| Luồng | Thành công | Nhánh thay thế / ngoại lệ | Truy xuất |
|---|---|---|---|
| 1 · Open Bill | Xác minh vai trò/ca và bàn, mở bill đúng chi nhánh. Lưu giờ khách vào nếu có. | Nếu hai người cùng mở, chỉ tạo một bill mới; phiên kia tải bill đang có. Nếu bàn có nhiều bill do tách, chọn bill cần thao tác. | FR-01–02, TC-01–02 |
| 2 · Add/Change Items | Thêm từ menu chung với giá chi nhánh, sửa số lượng hoặc bỏ món trên bill mở, tính lại tổng. | Phiên bản cũ báo tải lại. Các lần đổi giá menu sau đó không sửa đơn giá đã chụp của món trên bill. | FR-02, TC-02, TC-14 |
| 3 · Split Bill | Thu ngân chọn số lượng, tạo bill con và chuyển món cùng giao dịch. Giữ nguồn món tặng và tổng tiền hai bill. | Chặn khi bill đã chốt, số lượng vượt hoặc bill gốc hết món; lỗi giữa chừng không để lại bill tách dở. | FR-03, TC-03–04, AT-02 |
| 4 · Cash Payment | Xác nhận phiên bản và tổng, ghi một khoản thu, chốt bill và xác định tình trạng bàn. | Gửi lại cùng khóa trả kết quả cũ; lệnh độc lập gặp bill đã chốt hoặc xung đột phiên bản. Khi mạng đứt sau gửi, kiểm tra kết quả trước khi thao tác tiếp. | FR-04, TC-05, TC-14, AT-03 |
| 5 · Manual Payment & Backfill | Chốt bill cũ nếu còn mở hoặc tạo bill mới nếu chưa có. Lưu giờ thực thu và giờ nhập riêng. 01:30 tính về ngày trước. | Lệch tiền giấy/tổng server chặn thao tác. Bill cũ đã chốt phải xem khoản thu hiện có, không nhập tiếp như bill chưa chốt. | FR-05, TC-06–07, AT-03–04 |
| 6 · Modify/Cancel Paid Bill | Quản lý/chủ xem bản gốc, nhập lý do, lưu thay đổi và chênh lệch. Doanh thu điều chỉnh về ngày chốt gốc. | Bị chặn nếu sai vai trò/chi nhánh, thiếu lý do hoặc phiên bản đã đổi. Khoản thu gốc không bị ghi đè. | FR-06, TC-08–09, AT-05 |
| 7 · Gift & Defective Items | Nhân viên ghi rõ lý do, số lượng, món tặng giá 0 hoặc cách làm lại/đổi món lỗi. Quản lý/chủ có thể duyệt trước hoặc sau chốt. | Từ chối trước chốt khôi phục đơn giá gốc đã lưu, tăng phiên bản và buộc thu ngân xem lại tổng. Từ chối sau chốt chỉ lưu quyết định và lý do. Ghi món lỗi và tặng không sinh xuất kho tự động. | FR-07, TC-10, AT-06 |
| 8 · Inventory Adjustment | Thu ngân nhập số đếm, lưu số tồn lúc đếm và chênh lệch. Tồn chờ duyệt không đổi. | Nếu số tồn đã đổi trước khi lưu phiếu, yêu cầu xác nhận lại căn cứ đếm. Chênh lệch 0 không tạo biến động. | FR-08, TC-11, AT-07 |
| 9 · Approval | Kiểm quyền, lưu người lập và người duyệt, áp điều chỉnh một lần nếu duyệt kho. Có thể tự duyệt nếu đủ quyền. | Nếu điều chỉnh sẽ làm tồn âm thì chặn và giữ phiếu chưa áp. Hai yêu cầu duyệt cùng phiếu không tạo hai biến động. | FR-07–08, TC-10–12, AT-07 |
| 10 · Revenue Reporting | Lọc phạm vi chi nhánh và kỳ, gộp giá trị bill hiệu lực theo giờ/ngày/tháng. | Không có dữ liệu thì trả tập rỗng, tổng 0; chi nhánh ngoài quyền bị từ chối; bill qua nửa đêm dùng ngày kinh doanh. | FR-09–10, TC-01, TC-13, AT-08–09 |

## 4. Sequence · Chốt bill và xử lý cạnh tranh

```mermaid
sequenceDiagram
    participant E as Nhân viên
    participant C as Thu ngân
    participant A as API
    participant D as PostgreSQL
    C->>A: Chốt tiền mặt (phiên bản, tổng, khóa lệnh)
    A->>A: Xác minh phiên, ca và chi nhánh
    A->>D: Bắt đầu giao dịch, tra khóa lệnh, khóa bàn và bill
    E->>A: Thêm món với phiên bản đang xem
    alt Cùng lệnh đã chốt thành công
        D-->>A: Trả kết quả đã lưu
        A-->>C: Cùng bill và khoản thu
    else Bill mở, phiên bản và tiền khớp
        A->>D: Ghi khoản thu, ngày kinh doanh, lịch sử và kết quả lệnh
        D-->>A: Commit
        A-->>C: Bill đã chốt
        A->>D: Phiên ghi món kiểm bill sau khi có khóa
        D-->>A: Bill đã chốt
        A-->>E: Không thêm món, tải lại bill
    else Món được ghi trước hoặc tiền không khớp
        D-->>A: Phiên bản mới hoặc tổng khác
        A-->>C: 409, xem lại bill và xác nhận lại
    end
```

## 5. Sequence · Kiểm đếm, phát sinh mới và duyệt

```mermaid
sequenceDiagram
    participant C as Thu ngân
    participant M as Quản lý
    participant A as API
    participant D as PostgreSQL
    C->>A: Lưu kiểm đếm 27, tồn lúc đếm 28
    A->>D: Lưu dòng kiểm đếm với chênh lệch -1
    C->>A: Nhập thêm 10
    A->>D: Ghi biến động và tồn 38
    M->>A: Duyệt chênh lệch đã lưu
    A->>D: Khóa dòng quyết định và bản ghi tồn
    alt Tồn sau áp chênh lệch không âm
        A->>D: Ghi -1, tồn 37, quyết định và audit
        D-->>A: Commit một lần
        A-->>M: Đã duyệt, tồn 37
    else Tồn sẽ âm
        A->>D: Hoàn tác, giữ phiếu chờ và tồn cũ
        A-->>M: STOCK_INSUFFICIENT, yêu cầu thu ngân kiểm lại
    end
```

## 6. Activity · Cấp tài khoản và phiên quầy

```mermaid
flowchart LR
    A[Quản lý tạo hoặc đặt lại cho nhân viên / thu ngân trong phạm vi] --> B[Cấp mật khẩu tạm]
    B --> C[Người dùng đăng nhập]
    C --> D{Cần đổi mật khẩu?}
    D -->|Có| E[Chỉ cho đổi mật khẩu hoặc đăng xuất]
    E --> F[Đổi thành công và đăng nhập bằng mật khẩu mới]
    D -->|Không| G[Phiên làm việc theo vai trò và chi nhánh]
    F --> G
    G -->|Có thao tác hợp lệ| G
    G -->|30 phút không thao tác| H[Yêu cầu đăng nhập lại]
    G -->|Tài khoản bị khóa hoặc đặt lại| H
```

Polling và việc mở tab mà không tương tác không kéo dài phiên. Quản lý chỉ tạo, khóa và đặt lại mật khẩu cho nhân viên/thu ngân trong chi nhánh phụ trách. Đề xuất Chủ quán mở khóa và đổi phạm vi của tài khoản hiện có; hành động cấp quyền quản trị cao cần kiểm tra riêng.

## 7. Bàn giao cho Phase 9

Các quy tắc hủy bill trống, từ chối món tặng trước/sau chốt và chốt bill 0đ đã được xác nhận. Xem [Testing Strategy](TESTING-STRATEGY.md) cho ca nghiệm thu, dữ liệu mẫu và điều kiện hoàn thành.
