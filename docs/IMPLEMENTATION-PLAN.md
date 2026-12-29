# Kiot POS V1 · Implementation Plan

**Phase 10 · Lộ trình phát triển và cổng nghiệm thu.** Nguồn: [yêu cầu nghiệp vụ](Kiot-POS-V1-Handoff.md), [RTM](TECHNICAL-REQUIREMENTS.md), [kiến trúc](ARCHITECTURE.md), [hợp đồng API](OPENAPI.json) và [chiến lược kiểm thử](TESTING-STRATEGY.md). Tài liệu là chỉ dẫn cho lượt phát triển sau khi được yêu cầu bắt đầu triển khai.

## 1. Các quyết định đã chốt cho bản duyệt

- Chạy trên máy tính local qua Docker Compose, bind ứng dụng vào `localhost`. Trình duyệt nghiệm thu là **Chrome**. Dữ liệu demo gồm hai chi nhánh, menu chung có giá riêng, bàn và tồn đầu kỳ. Responsive vẫn được kiểm trên Chrome ở kích thước mô phỏng điện thoại. Cloud và thiết bị quán thật thuộc đợt triển khai sau.
- Mốc duyệt nghiệp vụ đầu tiên bao gồm **chọn bàn, ghi/chỉnh món, bill tạm, PDF 80 mm theo nút In, tách bill, chốt tiền mặt và nhập bù**. Nhóm lập trình có thể hoàn thành đường bán hàng tối thiểu trước để tự kiểm tra, nhưng chỉ bàn giao mốc duyệt khi có cả tách và nhập bù.
- Seed đúng **một tài khoản cho mỗi vai trò**. `scripts/Initialize-Local.ps1` tạo mật khẩu tạm vào `.local/` trước khi seed. Git bỏ qua thư mục này; mật khẩu không hiện trong log. Mỗi tài khoản phải đổi mật khẩu ở lần đăng nhập đầu tiên. Dữ liệu và credentials kiểm thử tách biệt với bốn tài khoản demo.

| Tài khoản mẫu đề xuất | Vai trò | Dữ liệu/phạm vi để tự duyệt |
|---|---|---|
| `nhanvien.demo` | Nhân viên | Được phân ca ở A; thao tác tại bàn, đánh dấu tặng/lỗi và hủy bill trống. |
| `thungan.demo` | Thu ngân | Được phân ca ở A; tách/chốt, nhập bù, nhập/xuất và kiểm kho. |
| `quanly.demo` | Quản lý | Phụ trách A; duyệt, sửa/hủy bill đã chốt, quản trị Nhân viên/Thu ngân ở A. |
| `chuquan.demo` | Chủ quán | Xem A, B và tổng hợp; thực hiện nghiệp vụ cấp cao. |

Ca mẫu phục vụ nghiệm thu cần có hiệu lực vào lúc chạy bản duyệt. Giờ ca dùng cho fixture cần tạo được tình huống qua nửa đêm mà vẫn giữ quy tắc ngày kinh doanh. Ca nhập bù và thao tác đồng thời có thể tái tạo riêng trong integration test.

## 2. Cấu trúc dự án đề xuất

| Khu vực | Nội dung dự kiến |
|---|---|
| `backend/` | Một ứng dụng Rust/Axum với các module `identity`, `operations`, `sales`, `inventory`, `reporting`, `audit` và tầng SQLx. |
| `frontend/` | React/TypeScript với Vite, React Router, Tailwind CSS và TanStack Query; tổ chức theo feature và sử dụng schema API làm hợp đồng. |
| `backend/migrations/` | Migration PostgreSQL có thứ tự và được kiểm trên DB integration. |
| `backend/seeds/` | Dữ liệu demo local và fixture integration tách riêng. Dữ liệu mẫu không tự ghi đè dữ liệu đã duyệt. |
| `tests/` hoặc thư mục test trong từng app | Kiểm thử hợp đồng, tích hợp DB, tranh chấp bill/kho và E2E Chrome; giữ kiểm thử thuần gần module phụ trách. |
| Cấu hình Compose ở repo root | App và PostgreSQL, named volume, cổng app chỉ mở trên máy local, lệnh migration/seed có chủ đích. |

Khi bắt đầu Development, chọn và khóa phiên bản cụ thể sau khi đối chiếu tài liệu chính thức về phiên bản Rust/Node hỗ trợ, các feature SQLx/PostgreSQL, Vite/React và công cụ kiểm thử. Ghi kết quả vào ADR. Không đưa mật khẩu thật, khóa hoặc secret vào cấu hình mẫu.

### Phụ thuộc triển khai

```mermaid
flowchart LR
    I[Identity, chi nhánh, phân ca] --> B[Sales · bàn, bill, tiền mặt]
    B --> S[Tách bill và nhập bù]
    B --> G[Món tặng/lỗi, sửa/hủy, audit]
    I --> K[Kho và duyệt điều chỉnh]
    S --> R[Báo cáo doanh thu và kho]
    G --> R
    K --> R
    R --> U[Nghiệm thu local đầy đủ]
```

Mở đầu với phần identity tối thiểu để chạy bán hàng có quyền thật. Audit cho giao dịch tài chính, chống ghi trùng và cô lập chi nhánh phải có ngay ở đường bán tối thiểu. Màn hình quản trị tài khoản đầy đủ, xử lý sau chốt và đối chiếu kho có thể bàn giao sau mốc duyệt bán hàng.

## 3. Milestones và cổng nghiệm thu

Độ phức tạp **vừa** hoặc **cao** là đánh giá tương đối theo số luồng, mức rủi ro dữ liệu và test tích hợp, chưa phải cam kết thời gian.

| Mốc | Mục tiêu, phạm vi và phụ thuộc | FR | Bàn giao, ca test và điều kiện qua mốc | Độ phức tạp |
|---|---|---|---|---|
| **M0 · Nền local** | Khởi tạo stack, kết nối DB, migration cơ sở, seed hai chi nhánh và bốn tài khoản. Thiết lập phiên, vai trò, chi nhánh và xác minh phân ca tối thiểu. Điều kiện đầu vào là đã chọn phiên bản tương thích. | FR-01, NFR-02 | Hướng dẫn chạy Compose và truy cập Chrome. TC-01, AT-01, các phần phiên của T9-07/08. Hai chi nhánh đọc/ghi đúng phạm vi; tài khoản mẫu đổi mật khẩu tạm. | Vừa |
| **M1a · Luồng bán tối thiểu, kiểm nội bộ** | Dựa trên M0. Mở bàn/bill, nhập/chỉnh/bỏ món, giá đúng chi nhánh, hủy bill trống, bill tạm và PDF 80 mm, chốt tiền mặt. Làm kiểm phiên bản, khóa ghi và idempotency ngay khi đưa chốt vào. | FR-02, FR-04 | Trên Chrome đi từ chọn bàn đến chốt, PDF đúng nội dung, không chốt trùng, hủy bill trống giữ lịch sử. TC-02, TC-05, TC-14; T9-01, T9-09–10. Bill 0đ cũng có thể được xác minh bằng fixture trước khi có UI tặng món. | Cao |
| **M1b · Mốc duyệt đầu tiên** | Dựa trên M1a. Thêm tách bill trước chốt, bill gốc còn món, nhập bù trên bill cũ hoặc tạo bill mới, ghi giờ thực thu và chặn lệch tiền giấy. | FR-02–05 | Người dùng có bốn tài khoản mẫu để duyệt. TC-03–07, AT-02–04, T9-05 cùng các ca M1a. Duyệt cả hai cách nhập bù và bàn chỉ trống sau bill mở cuối cùng. | Cao |
| **M2 · Ngoại lệ bán và tài khoản** | Dựa trên Sales đã ổn định. Làm tặng/lỗi, duyệt trước/sau, chốt 0đ từ luồng thực, sửa/hủy có lịch sử. Làm màn hình tạo/khóa/đặt lại mật khẩu cho người khác theo quyền; tái sử dụng luồng mật khẩu tạm và phiên idle 30 phút từ M0. | FR-01, FR-04, FR-06–07 | TC-08–10, AT-05–06, T9-02–04 và T9-06–08. Từ chối trước chốt trả giá gốc; sau chốt giữ bill. Tài khoản ngoài phạm vi bị từ chối. Audit và thu hồi phiên hoạt động. | Cao |
| **M3 · Kho và báo cáo** | Dựa trên M0, Sales và dữ liệu audit. Nhập/xuất, kiểm đếm, duyệt delta trên tồn hiện tại, chặn tồn âm. Báo cáo doanh thu theo ngày kinh doanh và kho theo phạm vi. | FR-08–10 | TC-11–13, AT-07–09, T9-11. Ví dụ 28 → đếm 27 → nhập 10 → duyệt −1 = 37; sai lệch âm bị chặn; doanh thu ca đêm và hai chi nhánh đúng. | Cao |
| **M4 · Nghiệm thu local đầy đủ** | Gộp M0–M3, chạy từ dữ liệu sạch, nghiệm thu bằng Chrome, rà soát phiên và truy vết, hoàn thiện hướng dẫn. | FR-01–10, NFR-01–04 | Bộ TC-01–14, AT-01–09 và T9-01–11; bất kỳ ca còn giả định phải được ghi và giải quyết theo quyền duyệt. Chốt bản demo chỉ khi qua Definition of Done trong Testing Strategy và không còn lỗi chặn. | Vừa |

| **M5 · Chuẩn bị vận hành local** | Phân ca trên web, sao lưu và phục hồi vào PostgreSQL riêng, diễn tập các lệnh đồng thời. | FR-01, NFR-01–03, phần sao lưu thử của NFR-05 | Phân ca đúng chi nhánh; quyền bán theo ca hiện hành; đối chiếu dữ liệu và báo cáo khi phục hồi; chạy sáu thứ tự trên ba cặp thao tác và kiểm UI bằng Skydive trên Chrome máy tính. | Vừa |

| **M6 · Quản trị menu, giá và bàn** | Menu chung do Chủ quán quản trị; Quản lý cấu hình giá, bật/tắt bán và bàn tại chi nhánh phụ trách. Nhập bù bill mới tra lịch sử giá theo giờ thực thu; chỉ ngừng bàn khi hết bill mở. | FR-01, FR-02, FR-03, FR-05, NFR-01–03 | Hai chi nhánh giá độc lập; bill giữ giá/tên đã ghi; chặn giá cũ trên quầy; đối chiếu giá lịch sử và bill giấy; kiểm hai thứ tự mở bill/ngừng bàn; Skydive trên Chrome local. | Cao |

| **M7 · Danh mục kho, kiểm nhiều mặt hàng và truy vết** | Chủ quán quản trị danh mục chung; Quản lý bật theo dõi tại chi nhánh phụ trách. Ghi phiếu nhiều dòng trong một lần lưu, chặn chênh lệch chờ trùng và giữ lịch sử dòng cũ. Báo cáo mở sổ kho và phiếu nguồn. | FR-01, FR-08, FR-10, NFR-01–03 | TC-11–12 và các ca M7 trong Testing Strategy. Kiểm cô lập chi nhánh, giao dịch đồng thời, dữ liệu cũ, tồn 37 lon, truy vết và phục hồi. Dùng Skydive trên Chrome máy tính. | Cao |

**Trạng thái:** Chủ quán đã duyệt M0 đến M7. Kết quả M7 local được ghi trong [Testing Strategy](TESTING-STRATEGY.md#12-kết-quả-nghiệm-thu-m7-local). Bản dành cho người đọc ngoài kỹ thuật nằm trong [Giới thiệu Kiot POS V1](GIOI-THIEU-KIOT-POS-V1.md). Nghiệm thu trên máy tính local. Thiết bị vật lý, Wi-Fi nội bộ và môi trường thật thuộc đợt sau.

## 4. Rủi ro và cách quản lý khi phát triển

| Rủi ro | Xử lý và cổng xác minh |
|---|---|
| Lệch tổng hoặc thu trùng khi nhiều người cùng thao tác | Kiểm thử hai kết nối DB, cả hai thứ tự thắng và trường hợp mất phản hồi; chặn bàn giao M1 nếu thất bại. |
| Dữ liệu khác chi nhánh xuất hiện trong bill, PDF hoặc báo cáo | Kiểm quyền tới đối tượng ở server và kiểm FK ghép; chạy lại khi thêm endpoint hoặc màn hình. |
| Nhập bù trùng giữa hai yêu cầu độc lập | Chốt bill cũ khi có. Số bill duy nhất và idempotency bảo vệ việc chốt trùng/gửi lại cùng lệnh, không suy ra hai lần nhập mới cùng một khoản thu giấy. Hướng dẫn thu ngân tra cứu trước khi nhập bù. |
| Phiếu kho áp delta sai hoặc duyệt lặp | Lưu căn cứ lúc đếm, khóa bản ghi tồn và duyệt trong transaction. Dùng ca 37 lon và ca tồn âm làm cổng M3. |
| Dấu vết món tặng khi tách một phần dòng | M2 giữ cùng sự kiện và một quyết định duyệt cho các phần tách. Khi từ chối, chỉ khôi phục giá phần bill đang mở; các phần đã chốt giữ nguyên. |
| Khuôn in PDF hoặc thời điểm không tương thích thiết bị quán | Nghiệm thu PDF 80 mm trên Chrome trước; khi có máy in/điện thoại thật, chạy lại ca in và responsive trước pilot vận hành. |
| Môi trường thật làm phát sinh yêu cầu hồi phục | Trước triển khai cloud, chốt backup, mức mất dữ liệu, thời gian khôi phục, quyền vận hành, HTTPS và test phục hồi. |

## 5. Đánh giá sẵn sàng và cách bàn giao

**Ready for Development — bản V1 local, theo milestone.** Phạm vi, stack, kiến trúc, hợp đồng API và các tình huống quan trọng về tiền, kho, quyền, phiên và vòng đời bill đã có tiêu chí để triển khai và nghiệm thu. Điểm còn mở về chi tiết dấu vết tặng khi tách, quyền cấu hình danh mục/phân ca và thông số kỹ thuật vận hành được gắn với các mốc liên quan. M0 và luồng M1 có thể bắt đầu mà không phải chờ lựa chọn cloud hoặc thiết bị quán.

**Điều kiện trước môi trường thực:** chưa có phiên bản thư viện được khóa và xác minh build, số liệu hiệu năng, nghiệm thu máy in/điện thoại thật, mục tiêu phục hồi hay lựa chọn cloud. Bộ ca kiểm thử là kế hoạch; chưa có kết quả chạy. Bản local dùng Chrome, dữ liệu demo và bốn tài khoản mẫu, nên không được xem là bản đã sẵn sàng vận hành với dữ liệu thật.

**Prompt khởi động cho AI Coding Agent:** Đọc `AGENTS.md`, [Handoff](Kiot-POS-V1-Handoff.md) và các thiết kế kỹ thuật. Thực hiện từng milestone theo xác nhận của chủ dự án; dừng khi M0 đã kiểm thử và chờ nghiệm thu trước M1. Dùng OpenAPI cập nhật làm hợp đồng. Dùng đúng stack đã duyệt và chỉ mở cổng localhost. Seed hai chi nhánh và bốn tài khoản, buộc đổi mật khẩu lần đầu và khóa phiên sau 30 phút không thao tác. Khi M1 được giao, cổng duyệt bán hàng đầu tiên vẫn là M1b gồm tách bill và nhập bù.
