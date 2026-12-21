# CoreDesk – tài liệu kỹ thuật

Phần mềm quản lý dự án cho team, chạy trên Windows và Linux, có bản điện thoại. Gồm: bảng việc, việc hôm nay, chat, tài liệu, file, lịch họp, bảng trắng, mã nguồn git, nhật ký lỗi, báo cáo. Tự xây toàn bộ, chỉ gọi API Google Drive, Google Meet (tạo phòng họp) và Gmail (gửi báo cáo).

## Cấu trúc

| Thư mục | Nội dung |
|---|---|
| `apps/desktop` | App Tauri 2 + React. Rust (`src-tauri`) chạy server kèm app khi máy là trạm chủ, tự cài bản cập nhật |
| `apps/server` | Server Node: Fastify (REST), WebSocket (realtime), PGlite (PostgreSQL nhúng), git server, sao lưu, Web Push |
| `apps/mobile` | Bản điện thoại (PWA): Chat, Thông báo, Tài khoản. Server phục vụ tại `/m/` |
| `packages/shared` | Kiểu dữ liệu, danh sách quyền và sự kiện WebSocket dùng chung |
| `docs/ui-sketch` | Phác thảo giao diện đã duyệt |

Cài app và đăng nhập cho thành viên: [docs/HUONG_DAN_DANG_NHAP.md](HUONG_DAN_DANG_NHAP.md). Chạy demo 2 người qua Tailscale: [docs/HUONG_DAN_DEMO.md](HUONG_DAN_DEMO.md). Quy trình cùng sửa code: [CONTRIBUTING.md](../CONTRIBUTING.md). Kế hoạch mạng nội bộ + WireGuard: [docs/TRIEN_KHAI_SERVER.md](TRIEN_KHAI_SERVER.md). Kết nối Google để tự tạo phòng Meet: [docs/HUONG_DAN_GOOGLE_MEET.md](HUONG_DAN_GOOGLE_MEET.md).

## Hai cách chạy server

Cùng một mã server, cùng schema DB, chạy theo một trong hai cách:

1. **Trạm chủ (kèm app):** mở app desktop, chọn vai **Trạm chủ**. App tự chạy server ở cổng 47800, nghe trên LAN; tắt app thì server tắt theo và đóng DB gọn. Lần đầu Windows hỏi cho phép `node.exe` qua tường lửa: chọn **Private network**.
2. **Server riêng (Linux, chạy 24/24):** chạy `dist/server.mjs` bằng Node 24 như một dịch vụ (`systemd`), máy khác vào qua Tailscale. Đặt `APP_VERSION` đúng phiên bản đang chạy và `APP_ADMIN_USERS` để quản trị được từ xa (xem [Biến môi trường](#biến-môi-trường-của-server)).

Máy khác chọn vai **Thành viên** và nhập IP của server. Server tắt thì app hiện dải đỏ MẤT KẾT NỐI và tự nối lại khi server mở lên.

**Máy dự phòng:** chạy thêm một server Linux thứ hai ở trạng thái chờ, tự kéo dữ liệu từ máy chính, tự nhận việc khi máy chính mất và gộp dữ liệu hai bên khi máy chính bật lại; app tự chuyển qua lại. Cài đặt và giới hạn: [deploy/du-phong/README.md](../deploy/du-phong/README.md).

## Đăng nhập và quyền

- Mỗi người đăng nhập bằng **tên + PIN** (4–8 chữ số). PIN băm bằng scrypt, không bao giờ trả ra API. Sai 5 lần thì khóa 5 phút. Phiên không dùng quá 30 ngày thì hết hạn.
- **Tài khoản đầu tiên:** DB chưa có ai thì máy trạm chủ (hoặc tên nằm trong `APP_ADMIN_USERS`) tự tạo tài khoản khi đăng nhập lần đầu. Người khác phải được quản trị thêm tên trước.
- **Quyền từng người:** quản trị tích quyền trong Cài đặt (dự án, việc, tài liệu và bảng trắng, error log, file, pull/push mã nguồn, lịch họp, gửi báo cáo, tạo nhóm chat). Danh sách đầy đủ ở `PERMISSIONS` trong `packages/shared`.
- **Ai thấy dự án nào:** chỉ người có tên trong tab **Thành viên** của dự án mới thấy dự án đó, kể cả quản trị. Dự án cũ chưa gán ai thì chỉ quản trị thấy, để vào gán người.
- **Quản trị:**
  - Không đặt `APP_ADMIN_USERS` và `APP_SUPER_ADMIN_USERS`: request từ chính máy trạm chủ (127.0.0.1) có toàn quyền quản trị.
  - Có đặt: chỉ các tên trong danh sách là quản trị (quản lý thành viên, PIN, quyền, Google, cập nhật). Tên trong `APP_SUPER_ADMIN_USERS` còn luôn thấy mọi dự án.

## Dữ liệu và sao lưu

- DB nằm trên ổ máy chạy server (trạm chủ Windows: `%APPDATA%\com.appadmin.desktop\server-data`), **không đặt DB trực tiếp trên ổ Google Drive**: Drive đồng bộ từng file trong lúc DB ghi, dễ hỏng dữ liệu.
- Cạnh thư mục DB còn các thư mục `-repos` (git), `-google` (token Google), `-push` (khóa Web Push) và `-updates` (bộ cài bản mới). Bản sao lưu chỉ gói thư mục DB, không gói các thư mục này (repo git có bản `.bundle` riêng). Bản ≤ 0.12.6 để bộ cài trong `<APP_DATA_DIR>/updates`: server tự dời ra `-updates` khi khởi động.
- File dự án mặc định nằm ở `APP_ADMIN_FILES`, cạnh thư mục sao lưu (cùng Google Drive). Chưa đặt thư mục sao lưu thì nằm trong `<APP_DATA_DIR>/files`.
- Server sao lưu cả DB thành một file `app-admin_YYYYMMDD-HHMMSS.tar.gz` vào thư mục sao lưu (trạm chủ mặc định `G:\My Drive\APP_ADMIN_BACKUP`): 60 giây sau khi mở, mỗi 30 phút nếu có thay đổi, và lúc tắt nếu có thay đổi. Giữ 30 bản mới nhất, chỉ xoá file đúng mẫu tên trên.
- Thư mục sao lưu không ghi được (Drive chưa chạy, mất ổ) thì server vẫn chạy bình thường, thanh trạng thái báo đỏ **SAO LƯU LỖI** và lần sau tự thử lại.

Khôi phục vào một thư mục **mới** (công cụ từ chối ghi đè thư mục đã có dữ liệu):

```powershell
npm run restore -w @app/server -- "G:\My Drive\APP_ADMIN_BACKUP\app-admin_20261203-175350.tar.gz" "C:\APP_ADMIN_RESTORE"
```

Sau đó mở app trạm chủ, bấm **Đổi** ở góc dưới trái, nhập thư mục vừa khôi phục vào ô Thư mục dữ liệu. Server Linux thì trỏ `APP_DATA_DIR` vào thư mục đó.

## Mã nguồn (git trên server)

- Mỗi dự án có các repo git, lưu ở `<APP_DATA_DIR>-repos\<DỰ ÁN>\<repo>.git` (cạnh DB, **không** đặt trên Google Drive vì git có rất nhiều file nhỏ).
- Máy chạy server cần cài [Git](https://git-scm.com/download/win). Chưa có git thì các trang khác vẫn chạy, chỉ trang Mã nguồn báo lỗi. Bản `.deb` tự kéo gói `git`.
- Tạo repo trên app, rồi trên máy thành viên:

```powershell
git clone http://<IP-server>:47800/git/DSP/firmware.git
```

- Git hỏi tên và mật khẩu: nhập **tên thành viên** và **PIN**. Chỉ thành viên của dự án mới clone được, và cần quyền Pull hoặc Push tương ứng. Nhập sai PIN tính chung số lần sai với màn đăng nhập.
- Push xong thì app hiện ngay: nhật ký "push N commit lên main", commit có `DSP-12` hoặc nhánh tên `…DSP-12…` tự hiện trong việc DSP-12.
- Sao lưu: sau mỗi lần push, server ghi lại `<thư mục sao lưu>\repos\<DỰ ÁN>\<repo>.bundle`. Khôi phục: `git clone <file>.bundle <thư mục>`.

## Bảng trắng

- Mỗi dự án có nhiều trang bảng trắng, vẽ bằng [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT) nhúng trong app. Font nằm trong app (`vite.config.ts` chép vào `public/excalidraw-assets`), không tải gì từ mạng.
- Nhiều người cùng mở một trang: hình và con trỏ đi qua WebSocket `/ws` của server (`board-sync.ts` phía app, `boards.ts` phía server). Hai người sửa cùng một hình thì bản có `version` lớn hơn thắng.
- Hình giữ trong RAM của server, ghi xuống DB sau khi ngừng vẽ 2 giây và luôn ghi trước mỗi lần sao lưu. Ảnh dán vào trang nằm ở `<thư mục file><DỰ ÁN>_bang-trang<id trang>`.
- Mất kết nối vẫn vẽ được; nối lại thì app tự gửi bù những hình chưa lên server.

## Bản điện thoại

- Mở `http://<IP-server>:47800/m/` trên điện thoại (trong mạng Tailscale), đăng nhập bằng tên + PIN, rồi chọn "Thêm vào màn hình chính".
- Thông báo đẩy (Web Push) cần trang mở qua **HTTPS**, ví dụ bằng Tailscale Serve. Server tự tạo khóa VAPID lần đầu, lưu ở `<APP_DATA_DIR>-push/vapid.json`.
- `npm run build:server` build luôn bản điện thoại và chép vào `dist/mobile`, nên chỉ cần triển khai một thư mục `dist`.

## Cập nhật app

- Quản trị nạp bộ cài mới (`.exe`, `.deb`, `.AppImage`) lên server trong Cài đặt, hoặc chép thẳng vào `<APP_DATA_DIR>-updates`.
- Server quét thư mục này mỗi 30 giây. Có bản mới hơn thì báo cho mọi app đang mở; app tải đúng gói cho hệ điều hành của mình, kiểm SHA-256 rồi tự cài và mở lại.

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

Bộ cài Windows nằm ở `apps/desktop/src-tauri/target/release/bundle/nsis/`. Bản Linux (`.deb`, `.AppImage`) build trên GitHub Actions (`.github/workflows/build.yml`) hoặc trên máy Linux bằng cùng lệnh. Đánh tag `vX.Y.Z` thì `.github/workflows/release.yml` build đủ 3 bộ cài.

Chạy riêng server (thử API, cổng thử 47811 để không đụng app đã cài):

```powershell
$env:APP_DATA_DIR="data"; $env:APP_PORT="47811"; npm run dev:server
```

```powershell
npm run dev:mobile
```

```powershell
npm run typecheck
```

## Biến môi trường của server

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `APP_PORT` | 47800 | Cổng HTTP và WebSocket |
| `APP_HOST` | 0.0.0.0 | Địa chỉ nghe |
| `APP_VERSION` | `dev` | Phiên bản server báo ra; app desktop tự truyền vào |
| `APP_DATA_DIR` | `./data` | Thư mục DB PGlite |
| `APP_EXIT_ON_STDIN_CLOSE` | (tắt) | `1`: tắt server khi app đóng stdin |
| `APP_ADMIN_USERS` | (trống) | Tên quản trị, cách nhau dấu phẩy. Có đặt thì máy 127.0.0.1 không còn tự là quản trị |
| `APP_SUPER_ADMIN_USERS` | (trống) | Tên quản trị toàn quyền, luôn thấy mọi dự án |
| `APP_BACKUP_DIR` | (trống = tắt) | Thư mục sao lưu |
| `APP_BACKUP_EVERY_MIN` | 30 | Chu kỳ sao lưu khi có thay đổi |
| `APP_BACKUP_KEEP` | 30 | Số bản sao lưu giữ lại |
| `APP_STARTUP_BACKUP_DELAY_SEC` | 60 | Sao lưu lần đầu sau khi mở chừng này giây |
| `APP_FILES_DIR` | `APP_ADMIN_FILES` cạnh thư mục sao lưu | Thư mục file dự án |
| `APP_GOOGLE_DIR` | `<APP_DATA_DIR>-google` | Thư mục token và OAuth client Google, ngoài bản sao lưu |
| `APP_REPOS_DIR` | `<APP_DATA_DIR>-repos` | Thư mục chứa các repo git |
| `APP_GIT` | `git` | Đường dẫn tới git nếu git không nằm trong PATH |
| `APP_PUSH_DIR` | `<APP_DATA_DIR>-push` | Khóa VAPID cho Web Push |
| `APP_PUSH_SUBJECT` | `mailto:…` | Địa chỉ liên hệ gửi kèm Web Push |
| `APP_MOBILE_DIR` | `dist/mobile` | Thư mục bản điện thoại đã build |
| `APP_UPDATES_DIR` | `<APP_DATA_DIR>-updates` | Thư mục bộ cài bản mới |
| `APP_PEER_ADDRESS` | (trống) | Địa chỉ server còn lại (máy chính ↔ máy dự phòng), báo cho app qua `/api/health` |
| `APP_REPLICA_TOKEN` | (trống = tắt) | Mã để máy kia lấy DB qua `/api/replica/db` |
| `APP_STANDBY_FILE` | `<APP_DATA_DIR>-standby` | Có file này thì server đang chờ (máy dự phòng) |
| `APP_UPDATE_SCAN_SEC` | 30 | Chu kỳ quét bộ cài mới |
| `APP_REMIND_EVERY_SEC` | 60 | Chu kỳ kiểm nhắc lịch họp |
| `APP_BOARD_SAVE_MS` | 2000 | Bảng trắng: ghi xuống DB sau khi ngừng vẽ chừng này ms |
| `APP_LOG` | `info` | Mức log |
| `APP_LOG_REQUESTS` | (tắt) | `1`: ghi log từng request |
