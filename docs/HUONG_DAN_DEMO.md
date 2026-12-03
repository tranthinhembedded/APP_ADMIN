# Hướng dẫn chạy demo 2 người

Máy của Thịnh là **trạm chủ** (giữ dữ liệu). Người thứ hai là **thành viên**, ở đâu cũng được, nối vào qua Tailscale. Tất cả đều miễn phí.

| Thành phần | Dùng gì | Chi phí |
|---|---|---|
| Mạng riêng giữa 2 máy | Tailscale, gói Personal | Miễn phí (tối đa 3 người dùng) |
| Bộ cài | GitHub Release của repo private | Miễn phí (2 000 phút Actions/tháng) |
| Sao lưu | Thư mục Google Drive của trạm chủ | Dùng dung lượng Drive sẵn có |

Dữ liệu chỉ có **một bản** ở trạm chủ. Mọi thay đổi của cả hai đi thẳng vào bản đó và được đẩy realtime sang máy còn lại, nên không có chuyện hai bản lệch nhau. Đổi lại, **trạm chủ phải đang mở app** thì thành viên mới dùng được.

## A. Trạm chủ (Thịnh) – làm một lần

1. Cài bản mới nhất từ trang Release: https://github.com/tranthinhembedded/APP_ADMIN/releases
2. Mở app, chọn **TRẠM CHỦ**, để trống ô Thư mục dữ liệu, giữ ô sao lưu `G:\My Drive\APP_ADMIN_BACKUP`, bấm **BẮT ĐẦU**.
3. Windows hỏi cho `node.exe` qua tường lửa: chọn **Private networks**, bấm **Allow**. Nếu lỡ bấm Cancel, mở PowerShell **Run as administrator** rồi chạy:

```powershell
New-NetFirewallRule -DisplayName "APP ADMIN 47800" -Direction Inbound -Protocol TCP -LocalPort 47800 -Profile Private -Action Allow
```

4. Chia sẻ máy cho người thứ hai trong Tailscale: vào https://login.tailscale.com/admin/machines, ở dòng `desktop-e41p0k6` bấm **…** → **Share…**, nhập email Tailscale của người đó. (Cách khác: **Users → Invite users** để mời vào cùng tailnet.)
5. Thêm người đó làm collaborator để tải được bộ cài: repo trên GitHub → **Settings → Collaborators → Add people**. Hoặc gửi file `.exe` qua Google Drive.
6. Thanh trạng thái dưới cùng hiện `Tailscale 100.x.x.x`: gửi IP này cho người thứ hai.

## B. Thành viên (người thứ hai) – làm một lần

1. Cài Tailscale (https://tailscale.com/download), đăng nhập, bấm nhận lời mời chia sẻ máy từ Thịnh.
2. Cài APP ADMIN cùng phiên bản với trạm chủ (trang Release).
3. Mở app, chọn **THÀNH VIÊN**, nhập tên và IP Tailscale của trạm chủ (VD: `100.123.247.112`), bấm **BẮT ĐẦU**.

## C. Mỗi lần dùng

- Thịnh mở app trước. Thành viên mở sau, thấy board là đã nối.
- Dải đỏ **MẤT KẾT NỐI TRẠM CHỦ**: trạm chủ đang tắt app hoặc mất mạng. App tự nối lại, trong lúc đó không sửa được để tránh mất thay đổi.
- Dải vàng **KHÁC PHIÊN BẢN TRẠM CHỦ**: cài bản mới nhất từ trang Release.

## D. Khi cả hai cùng sửa code

Xem [CONTRIBUTING.md](../CONTRIBUTING.md): mỗi người làm trên nhánh riêng, gộp vào `main` qua Pull Request, phát hành bằng tag `vX.Y.Z` để CI build bộ cài mới cho cả hai.
