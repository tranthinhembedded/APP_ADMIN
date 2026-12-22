<p align="center">
  <img src="docs/readme/banner.svg" alt="CoreDesk – quản lý dự án cho team kỹ thuật" width="100%">
</p>

<p align="center">
  <a href="https://github.com/tranthinhembedded/APP_ADMIN/releases/latest"><img src="docs/readme/nut-tai-ve.svg" alt="Tải bản mới nhất" height="52"></a>
</p>

<p align="center">
  <a href="#tính-năng">Tính năng</a> &nbsp;•&nbsp;
  <a href="#kiến-trúc">Kiến trúc</a> &nbsp;•&nbsp;
  <a href="#bắt-đầu-trong-5-phút">Bắt đầu</a> &nbsp;•&nbsp;
  <a href="docs/KY_THUAT.md">Tài liệu kỹ thuật</a>
</p>

<br>

<p align="center">
  <img src="docs/readme/tour.gif" alt="Lướt qua các màn hình của CoreDesk" width="100%">
</p>

**CoreDesk** gom bảng việc, chat nhóm, lịch họp, tài liệu, bảng trắng và kho mã nguồn git vào một app duy nhất. Server chạy ngay trên máy của team: một máy Windows mở app là thành trạm chủ, hoặc một máy Linux chạy 24/24. Dữ liệu không đi qua dịch vụ bên thứ ba, ai sửa gì thì máy của cả nhóm thấy ngay qua WebSocket.

<table>
  <tr>
    <td width="33%" valign="top">
      <h3>Dữ liệu ở nhà</h3>
      DB, file và repo git nằm trên server của team. Tự sao lưu lên Google Drive mỗi 30 phút, giữ 30 bản.
    </td>
    <td width="33%" valign="top">
      <h3>Một app thay năm</h3>
      Việc, chat, họp, tài liệu, mã nguồn liên kết với nhau: commit ghi <code>DEM-12</code> tự hiện trong việc DEM-12.
    </td>
    <td width="33%" valign="top">
      <h3>Không sập vì một máy</h3>
      Máy dự phòng tự nhận việc khi server chính mất, trả lại dữ liệu khi máy chính bật lên. App tự chuyển qua lại.
    </td>
  </tr>
</table>

## Tính năng

### Bảng việc

Kéo thả việc qua bốn cột CẦN LÀM, ĐANG LÀM, CHỜ DUYỆT, XONG. Mỗi việc có mã riêng, người làm, nhãn, hạn chót, checklist và bình luận. Nhập cả bảng việc từ Excel hoặc CSV, tìm mọi thứ bằng <kbd>Ctrl</kbd> <kbd>K</kbd>.

<img src="docs/readme/man-hinh-bang-viec.png" alt="Bảng việc kiểu Kanban" width="100%">

### Chat nhóm

Mỗi dự án có kênh chat riêng, thêm cuộc trò chuyện 1-1 và nhóm nhỏ. Nhắc tên bằng `@`, gắn việc vào tin nhắn, dán ảnh, ghim tin và tìm trong lịch sử.

<img src="docs/readme/man-hinh-chat.png" alt="Chat nhóm dự án" width="100%">

### Mã nguồn

Server có sẵn git. Clone bằng tên và PIN, push xong là app hiện ngay cây thư mục, README, đồ thị nhánh, lịch sử commit và diff. Commit ghi `DEM-12` tự gắn vào việc DEM-12.

<img src="docs/readme/man-hinh-ma-nguon.png" alt="Kho mã nguồn git" width="100%">

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>Timeline</h3>
      <p>Xem cả dự án theo tuần, hai tuần hoặc tháng. Vạch hôm nay giúp thấy ngay việc nào đang trễ.</p>
      <img src="docs/readme/man-hinh-timeline.png" alt="Timeline dự án" width="100%">
    </td>
    <td width="50%" valign="top">
      <h3>Lịch họp</h3>
      <p>Họp trực tiếp hoặc Google Meet. Chọn Meet thì app tự tạo phòng, lưu link và nhắc cả nhóm khi gần tới giờ.</p>
      <img src="docs/readme/man-hinh-lich-hop.png" alt="Lịch họp theo tuần" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>Tài liệu</h3>
      <p>Viết Markdown, xếp trang con tối đa ba cấp, giữ lịch sử từng phiên bản. Ảnh gắn theo từng tài liệu (thêm, dán hoặc kéo vào), trỏ tới bằng <code>![](hinh/tên-file.png)</code>; xuất ra <code>.md</code>, có ảnh thì ra <code>.zip</code> kèm thư mục <code>hinh/</code>.</p>
      <img src="docs/readme/man-hinh-tai-lieu.png" alt="Tài liệu Markdown" width="100%">
    </td>
    <td width="50%" valign="top">
      <h3>Bảng trắng</h3>
      <p>Vẽ sơ đồ chung trên Excalidraw nhúng sẵn. Cả nhóm thấy nét vẽ và con trỏ của nhau, mất mạng vẫn vẽ tiếp được.</p>
      <img src="docs/readme/man-hinh-bang-trang.png" alt="Bảng trắng vẽ chung" width="100%">
    </td>
  </tr>
</table>

### Trên điện thoại

<table>
  <tr>
    <td width="26%"><img src="docs/readme/dien-thoai-trang-chu.png" alt="Danh sách nhóm chat trên điện thoại"></td>
    <td width="26%"><img src="docs/readme/dien-thoai-chat.png" alt="Chat nhóm trên điện thoại"></td>
    <td valign="middle">
      Mở <code>/m/</code> trên điện thoại, đăng nhập bằng tên và PIN rồi thêm vào màn hình chính. Không cần cài từ kho ứng dụng.
      <br><br>
      Nhận thông báo đẩy khi có tin nhắn, khi được giao việc hoặc sắp tới giờ họp.
    </td>
  </tr>
</table>

### Còn có

- **Việc hôm nay:** mỗi người tự lên danh sách việc trong ngày, kéo từ việc được giao sang.
- **File Drive:** kho file của dự án, có thư mục và thùng rác.
- **Liên kết:** lưu link cần thiết của dự án (datasheet, trang mua hàng…), dán địa chỉ là tự lấy tên trang, chia nhóm, ghim lên đầu, tìm được bằng Ctrl+K, xem được trên điện thoại.
- **Error log:** ghi lỗi gặp khi chạy thử, mức độ, người xử lý, gắn với việc liên quan.
- **Báo cáo:** tổng hợp tiến độ dự án và gửi bằng Gmail.
- **Phân quyền:** đăng nhập bằng tên và PIN; quản trị tích quyền cho từng người, mỗi người chỉ thấy dự án mình tham gia.
- **Tự cập nhật:** nạp bộ cài mới lên server một lần, mọi máy tự tải, kiểm SHA-256 rồi cài.

## Kiến trúc

<p align="center">
  <img src="docs/readme/kien-truc.svg" alt="Sơ đồ kiến trúc CoreDesk" width="100%">
</p>

| Thành phần | Công nghệ |
|---|---|
| App máy tính | Tauri 2, React 19, TypeScript |
| Server | Node 24, Fastify, WebSocket, PGlite (PostgreSQL nhúng) |
| Điện thoại | PWA, Web Push |
| Mã nguồn | git smart HTTP chạy trong server |
| Bảng trắng | Excalidraw |

## Bắt đầu trong 5 phút

1. Tải bộ cài ở trang [Releases](https://github.com/tranthinhembedded/APP_ADMIN/releases/latest): `.exe` cho Windows, `.deb` hoặc `.AppImage` cho Linux.
2. Trên máy làm server, mở app và chọn **Trạm chủ**. App tự chạy server ở cổng 47800.
3. Đặt tên và PIN cho tài khoản đầu tiên, tài khoản này là quản trị.
4. Vào **Cài đặt**, thêm tên các thành viên.
5. Trên các máy còn lại, chọn **Thành viên** và nhập IP của trạm chủ.

Cần server chạy 24/24 trên Linux, máy dự phòng hay kết nối Google Meet thì xem [tài liệu kỹ thuật](docs/KY_THUAT.md).

## Tài liệu

| Tài liệu | Nội dung |
|---|---|
| [Tài liệu kỹ thuật](docs/KY_THUAT.md) | Cấu trúc mã, cách chạy server, quyền, sao lưu, git, biến môi trường, lệnh build |
| [Hướng dẫn đăng nhập](docs/HUONG_DAN_DANG_NHAP.md) | Cài app và đăng nhập cho thành viên |
| [Chạy demo qua Tailscale](docs/HUONG_DAN_DEMO.md) | Hai người dùng thử qua mạng Tailscale |
| [Kết nối Google Meet](docs/HUONG_DAN_GOOGLE_MEET.md) | Tự tạo phòng họp Meet |
| [Triển khai server](docs/TRIEN_KHAI_SERVER.md) | Mạng nội bộ và WireGuard |
| [Máy dự phòng](deploy/du-phong/README.md) | Server thứ hai tự chuyển khi máy chính mất |
| [Cùng sửa code](CONTRIBUTING.md) | Quy trình nhánh, PR và phát hành |
