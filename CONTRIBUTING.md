# Quy trình làm việc chung

Hai người cùng sửa code, cùng chạy app. Mục tiêu: không ghi đè code của nhau, và hai máy luôn chạy cùng một phiên bản.

## 1. Nhánh

| Nhánh | Dùng cho |
|---|---|
| `main` | Bản chạy được. Không sửa thẳng, chỉ nhận code qua Pull Request |
| `thinh/<việc>` | Việc của Thịnh, VD: `thinh/timeline` |
| `<tên>/<việc>` | Việc của người thứ hai, VD: `an/chat` |

Mỗi việc một nhánh, nhỏ, xong trong 1–3 ngày. Nhánh càng sống lâu càng dễ xung đột.

## 2. Mỗi lần làm một việc

1. Lấy code mới nhất của `main` về:

```powershell
git switch main
```

```powershell
git pull
```

2. Tạo nhánh mới cho việc đó:

```powershell
git switch -c thinh/ten-viec
```

3. Sửa, chạy thử, commit, đẩy lên:

```powershell
git push -u origin thinh/ten-viec
```

4. Mở Pull Request vào `main`. CI tự kiểm tra kiểu và build Windows + Linux. Người kia xem qua rồi bấm **Squash and merge**.
5. Nếu `main` đã đổi trong lúc mình làm, cập nhật nhánh trước khi merge:

```powershell
git pull --rebase origin main
```

Có xung đột thì Git báo đúng file, đúng dòng. Sửa xong chạy `git add <file>` rồi `git rebase --continue`.

## 3. Chia việc để ít đụng nhau

- Nhận việc trên board của chính app (hoặc báo trong chat) trước khi làm, tránh hai người sửa cùng một màn.
- Màn mới đặt ở file riêng trong `apps/desktop/src/` thay vì dồn vào `App.tsx`.
- Kiểu dữ liệu dùng chung chỉ sửa ở `packages/shared`: đổi một trường là cả app lẫn server báo lỗi ngay khi chạy `npm run typecheck`.

## 4. Thay đổi database

- Migration ở `apps/server/src/db.ts`, mảng `MIGRATIONS`. **Chỉ thêm bước mới vào cuối, không sửa bước đã có**: bước cũ đã chạy trên DB thật của trạm chủ.
- Hai người cùng thêm migration thì Git báo xung đột ở cuối mảng: xếp lại theo thứ tự merge, bước của người merge sau đứng sau.

## 5. Phát hành bản mới cho cả hai máy

Sau khi merge vào `main`, người phụ trách phát hành tăng phiên bản và gắn tag:

```powershell
git switch main
```

```powershell
git pull
```

```powershell
npm version 0.2.0 -m "Phát hành v%s"
```

```powershell
git push origin main --follow-tags
```

GitHub Actions tự build và tạo Release `v0.2.0` kèm bộ cài Windows (`.exe`) và Linux (`.deb`, `.AppImage`), mất khoảng 10–15 phút. Cả hai tải bản đó về cài đè lên bản cũ, dữ liệu vẫn giữ nguyên.

Trạm chủ phải cài bản mới trước. Máy thành viên còn chạy bản khác sẽ thấy dải vàng **KHÁC PHIÊN BẢN TRẠM CHỦ** và chỉ xem được, không sửa được dữ liệu. Cài xong là tự hết.
