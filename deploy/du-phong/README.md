# Hai server: máy chính + máy dự phòng

Máy chính (server lớn) phục vụ cả nhóm. Máy dự phòng (mini) chạy 24/24 nhưng **chờ**: chỉ trả `/api/health`, mọi API khác trả 503. Mỗi phút `dong-bo.sh` trên máy dự phòng kiểm máy chính:

| Tình huống | Máy dự phòng làm gì |
|---|---|
| Máy chính sống | Kéo DB (`/api/replica/db`) và các thư mục `files`, `data-repos`, `data-google`, `data-push`, `data-updates` (rsync) khi máy chính có thay đổi, cách nhau ít nhất 5 phút, và ít nhất 1 giờ một lần |
| Máy chính mất 3 phút liền | Nhận việc: xoá file chờ, bắt đầu phục vụ |
| Máy chính sống lại, dù đang chờ hay đã tự phục vụ bằng dữ liệu cũ | Cho cả hai máy chờ, **gộp dữ liệu hai bên** (`gop-db.mjs`), nạp bản gộp về cả hai. Máy chính phục vụ tiếp, máy dự phòng chờ lại |
| Gộp lỗi | Máy dự phòng phục vụ tiếp bằng dữ liệu của mình, máy chính vẫn chờ, 15 phút sau thử lại |

Máy chính bật lên thì `kiem-tra-may-kia.sh` (ExecStartPre) hỏi máy dự phòng: đang nhận việc thì máy chính chờ. Không hỏi được trong 60 giây thì máy chính chạy bằng dữ liệu đang có, máy dự phòng lên lại sẽ gộp sau.

## Gộp hai chiều

So cả hai DB với `du-phong/goc.tar.gz` (lần cuối hai máy giống nhau) để biết bên nào thêm, sửa, xóa:

| Trường hợp | Kết quả |
|---|---|
| Thêm mới ở hai bên | Giữ cả hai. Trùng mã việc (VD: `CTH-7`) thì bên tạo sau lấy số kế tiếp. Hai dự án cùng mã thành một |
| Cùng sửa một dòng | Khác ô thì giữ cả hai. Cùng ô thì lấy bản sửa sau; bảng không ghi giờ sửa (checklist, dự án, lịch họp) thì lấy bản của máy dự phòng |
| Cùng sửa một tài liệu | Lấy bản sửa sau, bản kia nằm trong lịch sử phiên bản |
| Một bên xóa, bên kia vừa sửa | Giữ lại. Riêng thành viên, phiên đăng nhập, người trong dự án: đã xóa là xóa |
| Bảng trắng | Gộp từng hình, theo luật của Excalidraw |
| Tin nhắn | Xếp theo giờ gửi, tin chưa xem vẫn là chưa đọc |
| File | Giữ file của cả hai bên |
| Repo git | Nhánh đi trước thì tiến theo. Lệch nhau thì giữ nhánh của máy chính, bản kia ở `may-du-phong/<giờ>/<nhánh>` |

Những chỗ phải chọn một bên được ghi trong `du-phong.log`. DB của hai máy trước khi gộp nằm ở `du-phong/da-gop/<giờ>/`, giữ 10 lần gần nhất.

Hai máy phải cùng phiên bản schema (cùng bản `app`) mới gộp được.

App desktop tự đổi server: máy chính báo địa chỉ máy dự phòng qua `/api/health` (`peer`). Máy chính mất hoặc đang chờ thì app dùng máy dự phòng, có lại thì quay về. Phiên đăng nhập nằm trong DB nên không phải nhập lại PIN.

Khoảng 5 phút dữ liệu ghi cuối cùng trên máy chính trước khi nó tắt có thể chưa kịp chép sang: lúc máy chính tắt thì tạm không thấy, máy chính bật lại thì được gộp vào.

Chưa tự chuyển: bản điện thoại `/m/` (mở theo địa chỉ máy chính) và `git remote` (đổi tay sang `http://<máy dự phòng>:47800/git/...` khi cần push lúc máy chính tắt).

## Cài đặt

Cả hai máy dùng cùng bố cục `~/coredesk` (`app`, `node`, `data`, `files`, …) như server hiện có.

1. Chép script vào `~/coredesk/bin` trên **cả hai** máy: `nap-db.mjs`, `nap-db.sh`, `kiem-tra-may-kia.sh`, `dong-bo.sh`, `gop-db.mjs`, `gop-repo.sh` (`chmod +x *.sh`). Máy chính cần có `git` nếu có repo.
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

## Nâng từ bản script cũ (trả dữ liệu một chiều)

1. Máy dự phòng: `systemctl --user stop coredesk-dong-bo.timer`.
2. Chép `dong-bo.sh`, `gop-db.mjs`, `gop-repo.sh` vào `~/coredesk/bin` trên cả hai máy.
3. Máy dự phòng: `cp ~/coredesk/du-phong/nhan.tar.gz ~/coredesk/du-phong/goc.tar.gz` (lần kéo gần nhất làm gốc).
4. Máy dự phòng: `systemctl --user start coredesk-dong-bo.timer`.

## Kiểm thử

`npm run test:du-phong` (Linux, khoảng 3 phút): gộp DB với schema thật, và chạy `dong-bo.sh` với hai server thật ở cổng 47813, 47814.
