# Hai server: máy chính + máy dự phòng

Máy chính (server lớn) phục vụ cả nhóm. Máy dự phòng (mini) chạy 24/24 nhưng **chờ**: chỉ trả `/api/health`, mọi API khác trả 503. Mỗi phút `dong-bo.sh` trên máy dự phòng kiểm máy chính:

| Tình huống | Máy dự phòng làm gì |
|---|---|
| Máy chính sống | Kéo DB (`/api/replica/db`) và các thư mục `files`, `data-repos`, `data-google`, `data-push`, `data-updates` (rsync) khi máy chính có thay đổi, cách nhau ít nhất 5 phút, và ít nhất 1 giờ một lần |
| Máy chính mất 3 phút liền | Nhận việc: xoá file chờ, bắt đầu phục vụ |
| Máy chính bật lại | `kiem-tra-may-kia.sh` (ExecStartPre) thấy máy dự phòng đang nhận việc nên cho máy chính **chờ**. Máy dự phòng trả DB và file về máy chính, máy chính chạy lại, máy dự phòng chờ lại |
| Cả hai cùng nhận việc (mạng giữa hai máy đứt mà người dùng vẫn vào được máy chính) | Máy dự phòng chờ lại. Đã có người ghi vào nó thì cất DB của nó ở `~/coredesk/du-phong/xung-dot/<giờ>/db.tar.gz` để gộp tay |

App desktop tự đổi server: máy chính báo địa chỉ máy dự phòng qua `/api/health` (`peer`). Máy chính mất hoặc đang chờ thì app dùng máy dự phòng, có lại thì quay về. Phiên đăng nhập nằm trong DB nên không phải nhập lại PIN.

Mất tối đa khoảng 5 phút dữ liệu ghi cuối cùng trên máy chính trước khi nó tắt.

Chưa tự chuyển: bản điện thoại `/m/` (mở theo địa chỉ máy chính) và `git remote` (đổi tay sang `http://<máy dự phòng>:47800/git/...` khi cần push lúc máy chính tắt).

## Cài đặt

Cả hai máy dùng cùng bố cục `~/coredesk` (`app`, `node`, `data`, `files`, …) như server hiện có.

1. Chép script vào `~/coredesk/bin` trên **cả hai** máy: `nap-db.mjs`, `nap-db.sh`, `kiem-tra-may-kia.sh`, `dong-bo.sh` (`chmod +x *.sh`).
2. Tạo `~/coredesk/du-phong.env` (`chmod 600`) trên mỗi máy, cùng một mã `APP_REPLICA_TOKEN` (tạo bằng `openssl rand -hex 24`):

   Máy chính:
   ```
   APP_PEER_ADDRESS=<IP máy dự phòng>
   APP_REPLICA_TOKEN=<mã>
   ```
   Máy dự phòng:
   ```
   APP_PEER_ADDRESS=<IP máy chính>
   APP_REPLICA_TOKEN=<mã>
   PRIMARY_SSH=<user>@<IP máy chính>
   ```
3. Thêm vào `[Service]` của `coredesk.service` trên cả hai máy: `EnvironmentFile=%h/coredesk/du-phong.env`. Riêng máy chính thêm `ExecStartPre=%h/coredesk/bin/kiem-tra-may-kia.sh` và `TimeoutStartSec=120`.
4. Máy dự phòng: tạo khóa SSH (`ssh-keygen -t ed25519`), thêm khóa công khai vào `~/.ssh/authorized_keys` của máy chính. Thử `ssh <user>@<IP máy chính> true` không hỏi mật khẩu.
5. Máy dự phòng: `touch ~/coredesk/data-standby`, chép `coredesk-dong-bo.service` và `.timer` vào `~/.config/systemd/user/`, rồi:
   ```
   systemctl --user daemon-reload
   systemctl --user restart coredesk.service
   systemctl --user enable --now coredesk-dong-bo.timer
   ```
6. Máy chính: `systemctl --user daemon-reload && systemctl --user restart coredesk.service`.

Nhật ký: `~/coredesk/du-phong.log` trên máy dự phòng.

Phát hành bản mới thì cập nhật `app` trên cả hai máy.
