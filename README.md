# Kiot POS V1

Web POS cho quán café/bar nhiều chi nhánh. Phạm vi hiện tại là **M7 · Danh mục kho, kiểm kho và truy vết**. Yêu cầu và milestone nằm trong [docs/](docs/IMPLEMENTATION-PLAN.md).

## Chạy trên máy Windows

Cần Docker Desktop ở chế độ Linux containers, PowerShell 7 và Chrome. Rust, Node dùng để build và PostgreSQL chạy trong Docker. Chạy các lệnh sau từ thư mục gốc của repo:

```powershell
./scripts/Initialize-Local.ps1
docker compose build app
docker compose up -d --no-build
docker compose run --rm --no-deps seed
```

Mở [http://localhost:8080](http://localhost:8080) hoặc [http://127.0.0.1:8080](http://127.0.0.1:8080) bằng Chrome nếu dùng cấu hình mặc định. Nếu `8080` đã có dịch vụ khác dùng, đặt `KIOT_PORT=18081` trong `.env` và mở cùng địa chỉ với cổng mới. Dùng nhất quán địa chỉ đã chọn trong một phiên vì cookie của `localhost` và `127.0.0.1` tách biệt. Kiểm tra API và kết nối DB tại `/api/v1/health`. Chỉ cổng app bind `127.0.0.1`; PostgreSQL dùng mạng nội bộ của Compose.

Mở `.local/demo-accounts.json` trên máy của bạn để lấy mật khẩu tạm của `nhanvien.demo`, `thungan.demo`, `quanly.demo` và `chuquan.demo`. Không chia sẻ tệp này hoặc `.local/db-password.txt`. Đổi mật khẩu ở lần đăng nhập đầu rồi đăng nhập lại bằng mật khẩu mới. Sau khi đã đổi, tệp chỉ còn chứa giá trị tạm cũ. Chạy lại seed giữ nguyên mật khẩu đã đổi và số tài khoản. Ca demo có hiệu lực 16 giờ kể từ lúc khởi tạo, được mở lại khi chạy seed sau khi hết hạn.

Nhân viên và thu ngân có ca ở A. Quản lý phụ trách A. Chủ quán thấy cả A và B. Chọn bàn để mở bill, thêm món, sửa số lượng hoặc xem bill tạm. Bấm **In** để mở PDF 80 mm. Thu ngân trở lên có thể tách bill trước thanh toán và chốt tiền mặt. Khi đã thu tiền tay, chọn **Nhập bù bill này** nếu bill đang mở, hoặc **Nhập bù bill mới** khi chưa có bill. Giờ trên form nhập bù là giờ Việt Nam. Số tiền trên giấy phải khớp với tổng hệ thống.

Khi nâng cấp từ M2, chạy `docker compose build app` và `docker compose up -d --no-build`. Compose chạy migration mới trên DB hiện có. Giữ `.local/` và volume PostgreSQL để bảo toàn dữ liệu và mật khẩu đã đổi; không cần seed lại nếu ca demo còn hiệu lực.

**M2:** Trên bill mở, chọn **Ghi nhận món tặng/lỗi** ở dòng món. Quản lý có thể mở **Duyệt món tặng**; từ chối chỉ khôi phục giá cho phần còn trên bill mở. Trong **Tra cứu bill**, mở bill đã chốt để sửa/hủy có lý do hoặc xem lịch sử. **Quản trị tài khoản** hiển thị cho Quản lý và Chủ quán. Tạo/đặt lại chỉ hiển thị mật khẩu tạm một lần; cấp chi nhánh cho tài khoản chưa tạo ca làm việc.

**M3:** Chọn **Kho** để xem tồn, ghi nhập hoặc xuất thủ công và lưu số đếm cuối ngày. Lý do bắt buộc khi số đếm lệch tồn ghi nhận. Quản lý và Chủ quán có thể duyệt hoặc từ chối tại **Duyệt chênh lệch**. Số tồn chỉ đổi khi nhập, xuất hoặc duyệt thành công. Chọn **Báo cáo** để xem doanh thu theo ngày kinh doanh và theo giờ, ngày hoặc tháng, hoặc xem nhập–xuất–tồn và món tặng theo chi nhánh. Khi nâng cấp, có thể chạy lại seed để thêm mặt hàng nguyên liệu mẫu; seed giữ các số tồn và tài khoản hiện có.

Khi mạng rớt, ứng dụng hiển thị **Mất kết nối**. Nếu trình duyệt mất phản hồi sau khi gửi lệnh, chọn **Kiểm tra và thử lại yêu cầu trước** trên màn hình đang mở. Hệ thống dùng lại khóa của yêu cầu để tránh ghi khoản thu lần hai. Kết quả nghiệm thu và phạm vi cần kiểm trên thiết bị quán nằm trong [Testing Strategy](docs/TESTING-STRATEGY.md).

## Phân ca

Quản lý hoặc Chủ quán chọn **Phân ca** từ màn hình Chi nhánh. Chọn chi nhánh, nhập giờ bắt đầu và kết thúc theo giờ Việt Nam với định dạng `dd/mm/yyyy hh:mm`, rồi chọn tài khoản cho ca. Nhân viên và Thu ngân cần được cấp chi nhánh, đổi mật khẩu tạm và có ca đang hiệu lực thì mới thao tác được. Việc bỏ gán cập nhật quyền ở yêu cầu nghiệp vụ kế tiếp. Ca cũ và lịch sử thao tác vẫn tra được trong dữ liệu.

## Sao lưu và thử khôi phục local

Chạy từ thư mục gốc trong PowerShell 7 khi database nguồn đang chạy:

```powershell
$banSao = ./scripts/Backup-Local.ps1
$phucHoi = ./scripts/Restore-Local.ps1 -FileName $banSao.FileName
$phucHoi
```

Bản sao ở `.local/backups/`. Đây là dữ liệu nhạy cảm, gồm cả thông tin tài khoản đã băm. Bản sao bỏ dữ liệu phiên đang đăng nhập và bộ đếm thử mật khẩu. Lệnh phục hồi tự tạo một Compose project và volume riêng, chỉ chạy PostgreSQL. Khi cần mở bản phục hồi để xem, dùng một cổng còn trống và chạy app với cùng Compose project:

```powershell
$env:KIOT_PORT = '18083'
docker compose -p $phucHoi.Project up -d --no-build app
# Sau khi thử xong, dừng project thử và giữ volume
docker compose -p $phucHoi.Project down
Remove-Item Env:KIOT_PORT
```

## Cấu hình bán hàng

Chọn **Cấu hình bán hàng** và chi nhánh cần sửa. Chủ quán dùng **Menu và giá** để tạo món chung. Quản lý và Chủ quán đặt giá nguyên VND, bật bán theo chi nhánh, tạo hoặc ngừng bàn trong phạm vi được cấp. Xử lý hết bill mở trước khi ngừng bàn. Khi quầy báo giá đã đổi, kiểm tra giá mới rồi gửi lại thao tác thêm món.

Với **Nhập bù bill mới**, điền giờ thực thu trước để tải giá tại thời điểm đó. Khi nâng cấp từ M5, dữ liệu danh mục có mốc lịch sử đầu tiên từ migration 5. Mốc thực thu sớm hơn lịch sử được biết có thể báo thiếu dữ liệu. Nhập bù trên bill cũ dùng giá trên chính bill đó.

## Danh mục kho, kiểm kho và truy vết

Trong **Kho → Danh mục kho**, Chủ quán tạo mặt hàng dùng chung hoặc đổi tên. Quản lý hoặc Chủ quán bật theo dõi ở chi nhánh đã chọn. Thu ngân dùng **Kiểm nhiều mặt hàng** và ghi lý do ở mỗi dòng có chênh lệch. Nếu dữ liệu cũ có nhiều dòng chờ cùng mặt hàng, vào **Duyệt chênh lệch** để từ chối dòng trùng có lý do trước khi duyệt dòng còn lại.

Vào **Báo cáo → Nhập xuất tồn → Xem sổ kho** để xem biến động theo kỳ. Với biến động do duyệt kiểm kho, chọn **Mở phiếu kiểm kho** để tra phiếu nguồn.

## Kiểm thử M7 trên database sạch

```powershell
docker buildx build --no-cache-filter backend-test --target backend-test --load -t my-kiot:m7-test .
docker compose build app
Push-Location frontend
npm ci
npm run build
Pop-Location
./scripts/Test-M0.ps1 -IncludeM7
```

Kiểm thử Rust chạy rustfmt, Clippy và unit test. Script tạo một Compose project thử riêng, dùng cổng `18080` và credentials trong `.local/test/`, kiểm API trên PostgreSQL thật, chạy Playwright trên Chrome cài sẵn và kiểm log dịch vụ với mật khẩu mẫu. M5 chạy thêm các thứ tự khóa PostgreSQL và dựng bản phục hồi tạm ở cổng 18083 để đối chiếu dữ liệu và báo cáo. Khi xong, chỉ dọn project và volume thử do script vừa tạo. Dữ liệu demo được giữ lại.

`docker compose down` dừng bản demo và giữ dữ liệu trong volume. Chạy `docker compose up -d --no-build` để mở lại. Đừng thêm `--volumes` khi muốn giữ tài khoản và dữ liệu demo.
