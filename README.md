# APP ADMIN

Phần mềm quản lý dự án cho team (tiến độ, tài liệu, chat, Google Drive, Google Meet), chạy trên Windows và Linux. Tự xây toàn bộ, chỉ gọi API Google Drive và Google Calendar/Meet.

## Cấu trúc

| Thư mục | Nội dung |
|---|---|
| `apps/desktop` | App Tauri 2 + React. Rust (`src-tauri`) chạy server kèm app khi máy là trạm chủ |
| `apps/server` | Server Node: Fastify (REST), WebSocket (realtime), PGlite (PostgreSQL nhúng) |
| `packages/shared` | Kiểu dữ liệu dùng chung giữa app và server |
| `docs/ui-sketch` | Phác thảo giao diện đã duyệt |

Chạy demo 2 người qua Tailscale: [docs/HUONG_DAN_DEMO.md](docs/HUONG_DAN_DEMO.md). Quy trình cùng sửa code: [CONTRIBUTING.md](CONTRIBUTING.md). Kế hoạch khi có máy server riêng (mạng nội bộ + WireGuard): [docs/TRIEN_KHAI_SERVER.md](docs/TRIEN_KHAI_SERVER.md). Kết nối Google để tự tạo phòng Meet: [docs/HUONG_DAN_GOOGLE_MEET.md](docs/HUONG_DAN_GOOGLE_MEET.md).

## Mô hình chạy giai đoạn thử

- Một máy làm **trạm chủ**: mở app thì server tự chạy (cổng 47800, nghe trên LAN), tắt app thì server tắt theo và đóng DB gọn.
- Các máy khác chọn **thành viên** và nhập IP trạm chủ. Trạm chủ tắt thì máy thành viên hiện dải đỏ MẤT KẾT NỐI và tự nối lại khi trạm chủ mở lên.
- Lần đầu mở app trên trạm chủ, Windows hỏi cho phép `node.exe` qua tường lửa: chọn **Private network** để máy trong LAN kết nối được.
- Giai đoạn này chưa có đăng nhập: ai trong LAN biết IP đều đọc ghi được.

## Dữ liệu và sao lưu

- DB nằm trên ổ C (thư mục của app, `%APPDATA%\com.appadmin.desktop\server-data`), **không đặt DB trực tiếp trên ổ Google Drive**: Drive đồng bộ từng file trong lúc DB ghi, dễ hỏng dữ liệu.
- Trạm chủ sao lưu cả DB thành một file `app-admin_YYYYMMDD-HHMMSS.tar.gz` (khoảng 4 MB) vào thư mục sao lưu, mặc định `G:\My Drive\APP_ADMIN_BACKUP`: lúc mở app, mỗi 30 phút nếu có thay đổi, và lúc tắt app nếu có thay đổi. Giữ 30 bản mới nhất, chỉ xoá file đúng mẫu tên trên.
- Thư mục sao lưu không ghi được (Drive chưa chạy, mất ổ) thì server vẫn chạy bình thường, thanh trạng thái báo đỏ **SAO LƯU LỖI** và lần sau tự thử lại.

Khôi phục vào một thư mục **mới** (công cụ từ chối ghi đè thư mục đã có dữ liệu):

```powershell
npm run restore -w @app/server -- "G:\My Drive\APP_ADMIN_BACKUP\app-admin_20261203-175350.tar.gz" "C:\APP_ADMIN_RESTORE"
```

Sau đó mở app trạm chủ, bấm **Đổi** ở góc dưới trái, nhập thư mục vừa khôi phục vào ô Thư mục dữ liệu.

## Mã nguồn (git trên trạm chủ)

- Mỗi dự án có các repo git, lưu ở `%APPDATA%\com.appadmin.desktop\server-data-repos\<DỰ ÁN>\<repo>.git` (cạnh DB, **không** đặt trên Google Drive vì git có rất nhiều file nhỏ).
- Trạm chủ cần cài [Git](https://git-scm.com/download/win). Chưa có git thì các trang khác vẫn chạy, chỉ trang Mã nguồn báo lỗi. Bản `.deb` tự kéo gói `git`.
- Tạo repo trên app, rồi trên máy thành viên:

```powershell
git clone http://<IP-tram-chu>:47800/git/DSP/firmware.git
```

- Push xong thì app hiện ngay: nhật ký "push N commit lên main", commit có `DSP-12` hoặc nhánh tên `…DSP-12…` tự hiện trong việc DSP-12.
- Sao lưu: sau mỗi lần push, trạm chủ ghi lại `<thư mục sao lưu>\repos\<DỰ ÁN>\<repo>.bundle`. Khôi phục: `git clone <file>.bundle <thư mục>`.
- Chưa có đăng nhập: ai vào được mạng (Tailscale) đều push được. Muốn ghi tên người push thì clone bằng `http://<tên>@<IP>:47800/...` (không cần mật khẩu).

## Bảng trắng

- Mỗi dự án có nhiều trang bảng trắng, vẽ bằng [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT) nhúng trong app. Font nằm trong app (`vite.config.ts` chép vào `public/excalidraw-assets`), không tải gì từ mạng.
- Nhiều người cùng mở một trang: hình và con trỏ đi qua WebSocket `/ws` của trạm chủ (`board-sync.ts` phía app, `boards.ts` phía server). Hai người sửa cùng một hình thì bản có `version` lớn hơn thắng.
- Hình giữ trong RAM của server, ghi xuống DB sau khi ngừng vẽ 2 giây và luôn ghi trước mỗi lần sao lưu. Ảnh dán vào trang nằm ở `<thư mục file><DỰ ÁN>_bang-trang<id trang>`.
- Mất kết nối vẫn vẽ được; nối lại thì app tự gửi bù những hình chưa lên server.

## Lệnh

Cần Node 24 và Rust stable (Windows cần thêm Visual Studio C++ Build Tools).

```powershell
npm install
npm run build:server
npm run prepare-sidecar -w @app/desktop
```

```powershell
npm run dev:desktop
```

```powershell
npm run build:desktop
```

Bộ cài Windows nằm ở `apps/desktop/src-tauri/target/release/bundle/nsis/`. Bản Linux (`.deb`, `.AppImage`) build trên GitHub Actions (`.github/workflows/build.yml`) hoặc trên máy Linux bằng cùng lệnh.

Chạy riêng server (thử API):

```powershell
$env:APP_DATA_DIR="data"; npm run dev:server
```

## Biến môi trường của server

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `APP_PORT` | 47800 | Cổng HTTP và WebSocket |
| `APP_HOST` | 0.0.0.0 | Địa chỉ nghe |
| `APP_DATA_DIR` | `./data` | Thư mục DB PGlite |
| `APP_EXIT_ON_STDIN_CLOSE` | (tắt) | `1`: tắt server khi app đóng stdin |
| `APP_BACKUP_DIR` | (trống = tắt) | Thư mục sao lưu |
| `APP_BACKUP_EVERY_MIN` | 30 | Chu kỳ sao lưu khi có thay đổi |
| `APP_BACKUP_KEEP` | 30 | Số bản sao lưu giữ lại |
| `APP_GOOGLE_DIR` | `<APP_DATA_DIR>-google` | Thư mục token và OAuth client Google, ngoài bản sao lưu |
| `APP_REPOS_DIR` | `<APP_DATA_DIR>-repos` | Thư mục chứa các repo git |
| `APP_GIT` | `git` | Đường dẫn tới git nếu git không nằm trong PATH |
| `APP_BOARD_SAVE_MS` | 2000 | Bảng trắng: ghi xuống DB sau khi ngừng vẽ chừng này ms |
