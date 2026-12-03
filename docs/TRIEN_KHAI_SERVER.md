# Triển khai server nội bộ (phương án A)

Đây là kế hoạch cho giai đoạn có máy server riêng. Chưa làm. Giai đoạn demo hiện tại vẫn chạy như [HUONG_DAN_DEMO.md](HUONG_DAN_DEMO.md): máy anh Thịnh làm trạm chủ, các máy khác vào qua Tailscale.

## 1. Mục đích

- Nhóm 5 người, có thể lên khoảng 10 người.
- App chỉ dùng nội bộ. Không để web của app lộ ra Internet.
- Không phụ thuộc dịch vụ của bên thứ ba để vào được app. Dịch vụ bên ngoài duy nhất là Google Drive, chỉ dùng để chứa bản sao lưu đã mã hóa.
- Mất Internet thì người ngồi trong văn phòng vẫn làm việc được.

## 2. Các phương án đã xét

| Phương án | Bảo mật | Ổn định | Chi phí | Kết luận |
|---|---|---|---|---|
| **A. Mạng nội bộ + WireGuard tự dựng** | Rất cao | Rất cao | 0 đ | **Chọn** |
| B. Headscale | Cao | Khá | 0 đ | Thêm một máy chủ điều khiển phải tự bảo trì |
| C. Tailscale | Cao | Cao | Gói miễn phí tối đa 6 người, chỉ dùng phi thương mại; gói trả phí tính theo người/tháng | Phần quản lý thiết bị nằm ở Tailscale |
| D. Cloudflare Tunnel | Trung bình | Cao | 0 đ | Dữ liệu được giải mã tại Cloudflare |
| E. Mở web ra Internet + đăng nhập | Thấp | Trung bình | 0 đ | Không dùng |

Chọn A vì:

- WireGuard nằm sẵn trong nhân Linux, không cần máy chủ trung gian.
- Gói tin không có khóa hợp lệ thì server không trả lời. Quét cổng từ ngoài sẽ không thấy server.
- Mỗi người một khóa. Thu hồi khóa của một người không ảnh hưởng người khác.

## 3. Mô hình

```
  Ở xa (nhà, công trình)              Văn phòng (LAN 192.168.1.0/24)
  ┌──────────────┐                    ┌────────────────────────────────┐
  │ Laptop       │   Internet         │ Router ── mở UDP 51820 ──┐     │
  │ WireGuard    │ ═════════════════► │                          ▼     │
  │ 10.10.0.11   │   (đường hầm       │                ┌─────────────┐ │
  └──────────────┘    mã hóa)         │ PC văn phòng ──► │ Server      │ │
                                      │ WireGuard       │ wg0         │ │
                                      │ 10.10.0.12      │ 10.10.0.1   │ │
                                      │                 │ app :47800  │ │
                                      │                 └─────────────┘ │
                                      └────────────────────────────────┘
```

- Mạng WireGuard dùng dải `10.10.0.0/24`. Server có địa chỉ `10.10.0.1`, mỗi người một địa chỉ riêng từ `10.10.0.11` trở đi.
- **Mọi máy đều vào app qua WireGuard, kể cả máy trong văn phòng.** Server chỉ nghe trên `10.10.0.1`, nên trên LAN không có ai nhìn thấy app.
  - Toàn bộ dữ liệu đi trong đường hầm mã hóa, không cần dựng thêm HTTPS và chứng chỉ.
  - Máy lạ cắm vào LAN văn phòng cũng không vào được app.
- Mỗi máy chỉ đưa traffic vào dải `10.10.0.0/24` qua đường hầm. Lướt web vẫn đi đường bình thường.

## 4. Phần cứng và mạng cần chuẩn bị

| Hạng mục | Yêu cầu | Ghi chú |
|---|---|---|
| Máy server | Mini PC x86, RAM 8 GB, SSD 256–512 GB | Orange Pi 5 Plus cũng chạy được (Node và PGlite chạy trên ARM64) |
| Hệ điều hành | Ubuntu Server 24.04 LTS | Cài có mã hóa ổ đĩa (LUKS) |
| Bộ lưu điện (UPS) | Loại nhỏ, chạy được 10–15 phút | Để máy tắt gọn khi mất điện, tránh hỏng DB |
| Router văn phòng | Chuyển tiếp cổng UDP 51820 vào server | Chỉ mở đúng cổng này |
| IP public | IP tĩnh. Nếu không có thì dùng DDNS (tên miền tự cập nhật IP) | Người ở xa cần địa chỉ này để kết nối |

## 5. Các lớp bảo mật

| Lớp | Cách làm | Chống được gì |
|---|---|---|
| Mạng | WireGuard, mỗi người một cặp khóa | Người ngoài không vào được mạng |
| Tường lửa | `ufw` chặn mọi thứ, chỉ mở UDP 51820. App chỉ nhận kết nối từ `wg0`. SSH chỉ nhận từ LAN và `wg0` | Quét cổng, tấn công dịch vụ |
| SSH | Chỉ đăng nhập bằng khóa, tắt đăng nhập bằng mật khẩu và đăng nhập root | Dò mật khẩu SSH |
| Đăng nhập app | Mật khẩu băm bằng `scrypt` (có sẵn trong Node). Sai 5 lần thì khóa 15 phút. Phiên tự hết hạn | Đoán mật khẩu, dùng lại phiên cũ |
| Phân quyền | **Quản trị**: thêm/xóa người, dự án. **Thành viên**: làm việc trong dự án | Thao tác vượt quyền |
| Ổ đĩa | LUKS | Mất trộm máy server |
| Sao lưu | Mã hóa AES-256-GCM trên server rồi mới đẩy lên Google Drive | Lộ dữ liệu nếu tài khoản Drive bị chiếm |
| Nhật ký | Ghi đăng nhập thành công và thất bại kèm địa chỉ WireGuard. Mỗi địa chỉ ứng với một người | Truy vết sự cố |
| Cập nhật | Bật `unattended-upgrades` cho bản vá bảo mật | Lỗ hổng đã công bố |

Khóa giải mã bản sao lưu cất ở hai nơi: trên server (chỉ root đọc được) và một bản ngoại tuyến do anh Thịnh giữ (USB cất riêng). Không ghi khóa vào tài liệu, chat hay repo.

## 6. Việc phải sửa trong code

Chưa làm. Làm khi có máy server.

- [ ] **Chạy server độc lập.** Hiện server chạy kèm app trên trạm chủ. Cần tách thành dịch vụ `systemd` tự chạy khi máy khởi động.
  - Đặt `APP_HOST=10.10.0.1`. Biến này đã có sẵn.
  - Dịch vụ phải chờ `wg0` lên rồi mới chạy.
- [ ] **Đăng nhập.** Thêm bảng người dùng, đăng nhập và đăng xuất, mã phiên.
  - Bỏ cách gửi tên trong header `x-app-user`; server tự lấy tên người dùng từ phiên.
  - WebSocket cũng phải có mã phiên mới kết nối được.
- [ ] **Quản lý người dùng.** Màn quản trị: thêm người, đặt lại mật khẩu, khóa tài khoản.
- [ ] **Sao lưu lên Drive.** Linux không có Google Drive for desktop, nên server phải gọi API Google Drive để đẩy bản sao lưu đã mã hóa.
  - Thêm lệnh khôi phục từ bản đã mã hóa.
- [ ] **Kho file.** Đặt trên ổ server (`APP_FILES_DIR`). Sao lưu kèm DB, hoặc đẩy riêng lên Drive nếu dung lượng lớn.
- [ ] **App máy khách.** Bỏ chế độ trạm chủ. Chỉ còn ô nhập địa chỉ server (mặc định `10.10.0.1`) và màn đăng nhập.

## 7. Các bước dựng server

Ghi theo Ubuntu Server 24.04. Các lệnh chạy **trên máy server**.

1. Cài hệ điều hành, chọn mã hóa ổ đĩa (LUKS). Tạo một tài khoản quản trị, không dùng root.
2. Cài WireGuard và tường lửa:

   ```bash
   sudo apt update && sudo apt install -y wireguard ufw unattended-upgrades
   ```

3. Tạo khóa cho server:

   ```bash
   sudo sh -c 'umask 077; wg genkey > /etc/wireguard/server.key; wg pubkey < /etc/wireguard/server.key > /etc/wireguard/server.pub'
   ```

4. Tạo `/etc/wireguard/wg0.conf`. Thay `<...>` bằng giá trị thật. Mỗi người một khối `[Peer]`:

   ```ini
   [Interface]
   Address = 10.10.0.1/24
   ListenPort = 51820
   PrivateKey = <nội dung /etc/wireguard/server.key>

   [Peer]
   # Thinh - laptop
   PublicKey = <khóa công khai của máy Thịnh>
   AllowedIPs = 10.10.0.11/32
   ```

5. Bật WireGuard:

   ```bash
   sudo systemctl enable --now wg-quick@wg0
   ```

6. Tường lửa. `192.168.1.0/24` là dải LAN văn phòng, sửa cho đúng thực tế:

   ```bash
   sudo ufw default deny incoming
   sudo ufw default allow outgoing
   sudo ufw allow 51820/udp
   sudo ufw allow in on wg0 to any port 47800 proto tcp
   sudo ufw allow from 192.168.1.0/24 to any port 22 proto tcp
   sudo ufw allow in on wg0 to any port 22 proto tcp
   sudo ufw enable
   ```

7. SSH chỉ cho đăng nhập bằng khóa. Trong `/etc/ssh/sshd_config` đặt `PasswordAuthentication no` và `PermitRootLogin no`, rồi chạy `sudo systemctl restart ssh`.
   - **Thử đăng nhập bằng khóa ở một cửa sổ khác trước khi đóng phiên đang mở.**
8. Trên router văn phòng, chuyển tiếp UDP 51820 vào IP LAN của server.
9. Cài app server và dịch vụ `systemd`. Phần này làm sau khi xong mục 6.

## 8. Thêm và thu hồi một người

**Thêm người:**

1. Người đó cài app WireGuard (Windows, Linux, Android hoặc iOS), bấm tạo đường hầm mới. App tự sinh cặp khóa. Khóa riêng nằm luôn trên máy họ, không gửi đi đâu.
2. Người đó gửi **khóa công khai** cho quản trị.
3. Quản trị thêm một khối `[Peer]` vào `wg0.conf` với địa chỉ mới, rồi nạp lại cấu hình (không ngắt kết nối của người khác):

   ```bash
   sudo bash -c 'wg syncconf wg0 <(wg-quick strip wg0)'
   ```

4. Người đó điền vào app WireGuard:

   ```ini
   [Interface]
   Address = 10.10.0.12/32

   [Peer]
   PublicKey = <nội dung /etc/wireguard/server.pub>
   Endpoint = <IP public hoặc tên DDNS>:51820
   AllowedIPs = 10.10.0.0/24
   PersistentKeepalive = 25
   ```

5. Quản trị tạo tài khoản app cho người đó.

**Thu hồi** (nghỉ việc, mất máy):

1. Xóa khối `[Peer]` của người đó trong `wg0.conf`, rồi chạy lại lệnh `wg syncconf` ở bước 3.
2. Khóa tài khoản app của người đó.

## 9. Giới hạn và việc tiếp theo

- **Server là điểm duy nhất.** Server hỏng thì cả nhóm dừng.
  - Khôi phục bằng bản sao lưu gần nhất lên một máy khác, có thể mất tối đa 30 phút dữ liệu (chu kỳ sao lưu).
  - Nên tập khôi phục thử một lần trước khi dùng thật.
- **PGlite đủ cho nhóm 5–10 người.** Lên vài chục người hoặc cần nhiều tiến trình cùng ghi thì chuyển sang PostgreSQL.
- **Người ở xa phụ thuộc IP public của văn phòng.** IP đổi mà DDNS chưa cập nhật thì người ở xa mất kết nối vài phút. Người trong văn phòng không bị ảnh hưởng.
- **Từ Tailscale sang WireGuard** không cần chuyển dữ liệu: khôi phục bản sao lưu mới nhất của trạm chủ lên server rồi đổi địa chỉ trên các máy.
