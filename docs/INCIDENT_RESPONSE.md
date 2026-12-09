# Quy trình xử lý sự cố bảo mật — ITJobs

## 1. Khi nào phải báo cáo

Báo ngay khi có một trong các dấu hiệu:

- Lộ `.env`, JWT secret, connection string, Cloudinary key, SMTP password hoặc token.
- Đăng nhập bất thường, nhiều lần thất bại, tài khoản bị khóa bất thường.
- Người dùng xem/sửa/xóa được dữ liệu không thuộc quyền.
- Phát hiện file upload đáng ngờ, XSS, injection, malware hoặc dữ liệu bị thay đổi.
- API, website, MongoDB, Cloudinary hoặc backup ngừng hoạt động bất thường.

## 2. Mức độ

| Mức | Ví dụ | Thời hạn phản hồi nội bộ |
|---|---|---|
| P1 — Nghiêm trọng | Lộ secret, chiếm tài khoản quản trị, rò rỉ hàng loạt | Ngay lập tức |
| P2 — Cao | IDOR, dữ liệu nhạy cảm bị truy cập trái phép, lỗi auth | Trong ngày |
| P3 — Trung bình | Lỗi cấu hình, brute-force bị chặn, cảnh báo dependency | Trong 3 ngày |
| P4 — Thấp | Vấn đề hardening hoặc tài liệu | Trong 2 tuần |

## 3. Các bước xử lý

### Bước 1 — Ghi nhận

Ghi lại: thời gian phát hiện, người phát hiện, URL/API liên quan, tài khoản bị ảnh hưởng, request ID, log liên quan và tác động dự kiến. Không ghi mật khẩu, OTP, cookie hoặc secret vào biên bản.

### Bước 2 — Cô lập

Tùy tình huống: khóa tài khoản, thu hồi phiên, đổi secret, tắt endpoint/file bị ảnh hưởng, chặn IP/rule trên Cloudflare hoặc đưa dịch vụ về chế độ bảo trì. Không xóa bằng chứng trước khi sao lưu log cần thiết.

### Bước 3 — Đánh giá

Xác định phạm vi: dữ liệu nào, khoảng thời gian nào, tài khoản nào, có bị tải xuống/thay đổi hay không. Kiểm tra audit log, access log, Cloudflare events, Atlas activity và lịch sử deploy.

### Bước 4 — Khắc phục

Sửa nguyên nhân, review độc lập, chạy test bảo mật và triển khai có kiểm soát. Nếu dữ liệu bị thay đổi, dùng backup sạch để phục hồi trên môi trường riêng trước khi quyết định khôi phục production.

### Bước 5 — Phục hồi

Xác nhận healthcheck, đăng nhập, phân quyền, job, CV, upload và các API chính. Theo dõi sát log sau khi mở lại dịch vụ.

### Bước 6 — Kết thúc và cải tiến

Lập báo cáo nguyên nhân gốc, tác động, thời gian xử lý, biện pháp đã làm và việc phòng ngừa. Cập nhật checklist, test hoặc chính sách nếu cần.

## 4. Danh sách liên hệ cần điền

- Chủ hệ thống: `________________________________`
- Người thay thế: `________________________________`
- Email báo cáo: `________________________________`
- Nhà cung cấp cần liên hệ: Cloudflare / MongoDB Atlas / Cloudinary / hosting

## 5. Checklist sau khi lộ secret

- [ ] Đổi secret tại nhà cung cấp tương ứng.
- [ ] Cập nhật biến môi trường trên server và build/deploy lại.
- [ ] Thu hồi phiên hoặc tăng `tokenVersion` nếu liên quan tài khoản.
- [ ] Kiểm tra lịch sử truy cập và audit log.
- [ ] Kiểm tra connection string/backup/log có còn chứa secret không.
- [ ] Ghi lại thời gian hoàn thành và người xác nhận.
