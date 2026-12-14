# Hướng dẫn đăng nhập CoreDesk

Mỗi người đăng nhập bằng **tên** và **mã PIN** (4–8 chữ số). Server của nhóm chạy 24/24, máy bạn chỉ cần vào được mạng Tailscale của nhóm.

| Mục | Giá trị |
|---|---|
| Địa chỉ server (IP trạm chủ) | `100.126.217.114` |
| Server dự phòng | `100.77.204.4`: app tự chuyển sang, không cần gõ |
| Bản cài Windows | `CoreDesk_<phiên bản>_x64-setup.exe` trong thư mục Google Drive **APP ADMIN** |
| Bản cài Ubuntu | `.deb` hoặc `.AppImage` trong cùng thư mục |

## 1. Trước khi đăng nhập lần đầu

1. Nhờ quản trị **thêm tên bạn** vào nhóm (xem mục 5). Tên chưa được thêm thì không đăng nhập được.
2. Cài **Tailscale** và đăng nhập vào mạng Tailscale của nhóm (nhờ quản trị mời).
3. Cài CoreDesk từ thư mục Google Drive APP ADMIN.

## 2. Thiết lập máy (chỉ làm một lần)

Mở CoreDesk, màn **Thiết lập máy này** hiện ra:

1. Chọn **Thành viên**.
2. **Tên của bạn**: gõ đúng tên quản trị đã thêm, VD: `Thịnh`.
3. **IP trạm chủ**: `100.126.217.114`.
4. Bấm **Bắt đầu làm việc**.

Không chọn **Trạm chủ**: chế độ đó biến máy bạn thành một server riêng, dữ liệu không dùng chung với nhóm.

## 3. Đăng nhập

App tự kết nối tới server rồi hỏi PIN. Màn hình sẽ là một trong ba trường hợp:

| Màn hình hiện | Việc cần làm |
|---|---|
| **Đặt mã PIN lần đầu** | Tài khoản chưa có PIN. Gõ PIN mới (4–8 chữ số) hai lần, bấm **Lưu mã PIN & vào làm việc**. |
| **Nhập mã PIN để vào làm việc** | Gõ PIN, bấm **Đăng nhập**. |
| **Tài khoản chưa được cấp quyền** | Tên chưa có trên server. Nhờ quản trị thêm tên, rồi bấm **Kiểm tra**. |

- Đăng nhập xong, máy giữ phiên **30 ngày**. Không mở app quá 30 ngày thì phải nhập lại PIN.
- **Sai PIN 5 lần thì bị khóa 5 phút.** Nút Đăng nhập hiện số giây còn lại.
- Server chính tắt thì app tự chuyển sang server dự phòng, không phải đăng nhập lại. Thanh trạng thái hiện "đang dùng máy dự phòng".

## 4. Đổi PIN, đăng xuất, quên PIN

- **Đổi PIN:** **Cài đặt → Bảo mật & PIN**. Nhập PIN hiện tại, PIN mới hai lần, bấm **Đổi mã PIN**. Các thiết bị khác của bạn phải đăng nhập lại bằng PIN mới.
- **Đăng xuất:** bấm nút cạnh tên bạn ở góc dưới thanh bên trái.
- **Quên PIN:** nhờ quản trị đặt lại (mục 5). Quản trị có thể đặt PIN mới cho bạn, hoặc xóa PIN để bạn tự đặt lại ở lần đăng nhập sau.
- **Git** (clone, pull, push mã nguồn dự án): Git hỏi tên và mật khẩu thì gõ **tên thành viên** và **PIN**. Gõ sai PIN ở đây cũng tính vào 5 lần sai.

## 5. Dành cho quản trị: thêm người, đặt lại PIN

Mở **Cài đặt → Bảo mật & PIN**, kéo xuống danh sách thành viên.

1. **Thêm người:** gõ tên vào ô *Tên thành viên mới*. Ô *PIN ban đầu* có thể để trống, khi đó người đó tự đặt PIN lần đầu. Chọn *Quyền ban đầu* rồi bấm **Thêm**.
2. **Đặt lại PIN:** bấm **Đặt lại PIN** cạnh tên người đó. Gõ PIN mới, hoặc chọn xóa PIN để họ tự đặt. Người đó bị đăng xuất trên mọi thiết bị.
3. **Cho thấy dự án:** thêm tên người đó vào tab **Thành viên** của từng dự án. Chưa được thêm vào dự án nào thì đăng nhập xong vẫn không thấy dự án.

Cột trạng thái cạnh tên: **Đã đặt PIN** hoặc **Chưa đặt PIN** (người đó chưa đăng nhập lần nào).

## 6. Điện thoại

1. Cài Tailscale trên điện thoại và đăng nhập mạng của nhóm.
2. Mở trình duyệt, vào `http://100.126.217.114:47800/m/`.
3. Đăng nhập bằng tên + PIN như trên máy tính.
4. Chọn **Thêm vào màn hình chính** để dùng như một app.

## 7. Gặp lỗi

| App báo | Nguyên nhân thường gặp | Cách xử lý |
|---|---|---|
| Đang kết nối tới trạm chủ… (đứng mãi) | Tailscale chưa bật, hoặc gõ sai IP | Bật Tailscale, kiểm tra IP. Bấm **Đổi cấu hình máy** để sửa. |
| Không kết nối được trạm chủ | Cả hai server đều tắt | Báo quản trị. |
| Tài khoản chưa được trạm chủ tạo hoặc đã bị xóa | Tên gõ khác tên quản trị đã thêm | Sửa lại ở ô **Tên tài khoản** trên màn đăng nhập. |
| Sai mã PIN (còn N lần thử) | Gõ sai PIN | Gõ lại, hoặc nhờ quản trị đặt lại. |
| Trạm chủ vừa đặt PIN mới, đăng nhập lại | Quản trị vừa đặt lại PIN của bạn | Đăng nhập bằng PIN mới. |
| Khác phiên bản trạm chủ | App trên máy cũ hơn server | Bấm **Cập nhật ngay** ở thanh trên cùng. App tự cài rồi mở lại. |
