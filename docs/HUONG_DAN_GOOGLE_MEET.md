# Kết nối Google để tự tạo phòng Meet

Kết nối một lần trên máy trạm chủ. Sau đó, tạo cuộc họp hình thức Google Meet mà để trống link thì app tự tạo phòng và lưu link `https://meet.google.com/xxx-yyyy-zzz`. Máy nào trong nhóm tạo cuộc họp cũng được.

- **Không đụng Google Calendar.** App chỉ gọi Google Meet API để tạo phòng: không tạo sự kiện, không đọc lịch. Sửa hay xóa cuộc họp trong app cũng không gọi Google.
- **Quyền xin Google:** `meetings.space.created` (tạo phòng Meet) và email tài khoản. Không xin quyền lịch, mail, Drive.
- **Token và Client secret** chỉ nằm trên máy trạm chủ, trong thư mục `server-data-google`, nằm cạnh thư mục DB:
  - App trả về các máy chỉ trạng thái kết nối và email, không trả token hay secret.
  - Thư mục này không nằm trong bản sao lưu lên Drive.
  - Đổi thư mục dữ liệu thì phải kết nối Google lại.
- **Google lỗi** (mất mạng, chưa kết nối, quyền bị thu hồi) thì cuộc họp vẫn được lưu, link để trống, app báo lý do. Vẫn dán link Meet bằng tay được như cũ.

## 1. Tạo OAuth client trên Google Cloud (làm một lần, khoảng 10 phút)

Giao diện Google Cloud Console có thể đổi tên mục; tên dưới đây theo bản cuối 2026.

1. Vào <https://console.cloud.google.com/>, đăng nhập tài khoản Google sẽ dùng để tạo phòng họp. Tạo project mới, VD: `APP ADMIN`.
2. **APIs & Services → Library**: tìm **Google Meet REST API**, bấm **Enable**.
3. **Google Auth Platform** (OAuth consent screen):
   - **Branding**: App name `APP ADMIN`, chọn email hỗ trợ là email của mình.
   - **Audience**:
     - Tài khoản Google Workspace của công ty: chọn **Internal**.
     - Gmail cá nhân: chọn **External**, rồi bấm **Publish app** để chuyển sang **In production**.
       - Lý do: ở chế độ *Testing*, Google tự hủy quyền sau 7 ngày, phải kết nối lại hằng tuần.
       - App không cần gửi Google duyệt. Lúc đăng nhập, Google sẽ hiện cảnh báo "Google chưa xác minh ứng dụng này": bấm **Advanced → Go to APP ADMIN** để tiếp tục.
4. **Clients → Create client**:
   - Application type: **Desktop app**. Name: `APP ADMIN trạm chủ`.
   - Bấm **Create**, rồi bấm **Download JSON**. Tên file có dạng `client_secret_….apps.googleusercontent.com.json`.

**Không gửi file JSON này qua chat hay mail, không đưa vào repo.**

## 2. Đưa OAuth client vào trạm chủ

Chọn một trong hai cách:

- **Bỏ file JSON vừa tải vào thư mục Google của trạm chủ**:

  ```powershell
  explorer "$env:APPDATA\com.appadmin.desktop\server-data-google"
  ```

  Thư mục này được tạo khi mở app bản có tính năng Google Meet. Nếu đã đổi thư mục dữ liệu, thì đây là thư mục cùng tên với thư mục dữ liệu, thêm đuôi `-google`.
- **Nhập Client ID và Client secret trong app** (màn Lịch họp, khi giao diện kết nối Google đã có).

## 3. Kết nối Google

Trên **máy trạm chủ**, mở app, rồi mở link sau bằng trình duyệt trên chính máy đó (hoặc bấm nút kết nối trong app khi đã có):

```
http://127.0.0.1:47800/api/google/connect
```

Đăng nhập Google, bấm **Allow**. Trang hiện **ĐÃ KẾT NỐI GOOGLE** là xong. Máy thành viên không mở được link này. Đó là chủ ý, vì chỉ trạm chủ giữ quyền Google.

## 4. Ngắt kết nối

Ngắt trong app (khi giao diện đã có), hoặc thu hồi tại <https://myaccount.google.com/permissions>. Ngắt trong app sẽ xóa token trên máy và thu hồi quyền phía Google luôn.

## API cho giao diện

| API | Ai gọi được | Tác dụng |
|---|---|---|
| `GET /api/google/status` | Mọi máy | `{ configured, connected, email, error }`. WebSocket cũng đẩy sự kiện `google` mỗi khi đổi |
| `PUT /api/google/config` `{ clientId, clientSecret }` | App trên trạm chủ | Lưu OAuth client |
| `POST /api/google/connect` | App trên trạm chủ | Trả `{ url }` để app mở trình duyệt (`openExternal`) |
| `POST /api/google/disconnect` | App trên trạm chủ | Xóa token, thu hồi quyền |
| `POST /api/projects/:key/meetings` | Mọi máy | Hình thức `meet` và để trống `meetUrl` thì tự tạo phòng. Lỗi Google thì trả thêm `googleError` |
| `POST /api/meetings/:id/meet` | Mọi máy | Tạo phòng cho cuộc họp đã có mà chưa có link. Đã có link → 409, họp trực tiếp → 400, Google lỗi → 502 |
