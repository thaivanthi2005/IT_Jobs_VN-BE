# Chính sách bảo mật thông tin — ITJobs

**Phiên bản:** 1.0
**Phạm vi:** Backend, Frontend, MongoDB Atlas, Cloudinary, máy chủ triển khai và tài khoản quản trị liên quan đến ITJobs.

> Đây là chính sách vận hành nội bộ. Các mục đánh dấu “phải” là yêu cầu cần duy trì trong quá trình phát triển và triển khai; không được xem là bằng chứng rằng một biện pháp đã được cấu hình nếu chưa có biên bản kiểm tra.

## 1. Mục đích

Chính sách này nhằm bảo vệ tài khoản, thông tin ứng viên, dữ liệu nhà tuyển dụng, mã nguồn, khóa bí mật và tính liên tục của dịch vụ. Mọi thành viên có quyền truy cập hệ thống phải đọc, hiểu và tuân thủ tài liệu này.

## 2. Trách nhiệm

- **Chủ hệ thống:** phê duyệt thay đổi bảo mật, phân quyền và xử lý sự cố nghiêm trọng.
- **Người phát triển:** kiểm tra đầu vào, không ghi secret vào mã nguồn, review thay đổi và chạy kiểm thử trước khi deploy.
- **Người vận hành:** bảo vệ VPS, Cloudflare, MongoDB Atlas, backup và log; kiểm tra cảnh báo định kỳ.
- **Người dùng có quyền truy cập:** dùng tài khoản riêng, bật MFA khi có hỗ trợ, không chia sẻ mật khẩu hoặc cookie phiên.

Với dự án cá nhân, một người có thể kiêm nhiều vai trò nhưng vẫn phải ghi lại người thực hiện, thời điểm và kết quả kiểm tra.

## 3. Quản lý tài khoản và quyền truy cập

- Cấp quyền theo nguyên tắc **ít quyền nhất** và đúng vai trò.
- Không dùng chung tài khoản quản trị; không dùng tài khoản Atlas admin cho ứng dụng.
- Mật khẩu quản trị phải là mật khẩu riêng, dài và không dùng lại ở dịch vụ khác.
- Bắt buộc MFA cho tài khoản Cloudflare, MongoDB Atlas, GitHub, VPS và email vận hành nếu dịch vụ hỗ trợ.
- Thu hồi quyền ngay khi không còn phụ trách hoặc khi nghi ngờ tài khoản bị lộ.
- Rà soát danh sách quyền ít nhất mỗi quý và sau mỗi thay đổi nhân sự.

## 4. Bí mật và dữ liệu nhạy cảm

- `.env`, connection string, JWT secret, Cloudinary secret, SMTP password và Turnstile secret chỉ được lưu trong trình quản lý secret hoặc biến môi trường của máy chủ.
- Không commit secret, mật khẩu, OTP, JWT, CV hoặc dữ liệu thật vào Git, issue, ảnh chụp màn hình hay nhóm chat.
- Khi secret bị lộ: thu hồi/đổi secret, đăng xuất hoặc tăng phiên bản token khi phù hợp, kiểm tra log và lập biên bản sự cố.
- Không ghi mật khẩu, OTP, cookie, authorization header hoặc toàn bộ nội dung CV vào log.

## 5. Phát triển và triển khai an toàn

- Mọi dữ liệu từ client phải được validate ở backend; không tin quyền hạn hoặc ID do frontend gửi.
- Duy trì kiểm soát XSS, NoSQL injection, upload file, CSRF và phân quyền ở server.
- Chạy dependency audit định kỳ; cập nhật bản vá, đọc breaking change và chạy test sau khi cập nhật.
- Production phải dùng HTTPS, cookie bảo mật, CORS whitelist, header bảo mật và reverse proxy phù hợp.
- Review thay đổi liên quan đến xác thực, phân quyền, upload, thanh toán hoặc dữ liệu cá nhân trước khi deploy.
- Không dùng dữ liệu thật trong môi trường test nếu không cần thiết; dữ liệu test phải được xóa sau khi kiểm tra.

## 6. Sao lưu và phục hồi

- Xác định lịch backup MongoDB Atlas hoặc `mongodump` phù hợp với mức độ quan trọng của dữ liệu.
- Lưu bản backup ở nơi tách khỏi máy chủ ứng dụng; hạn chế quyền đọc và mã hóa khi lưu trữ/chuyển giao.
- Không coi volume Docker hoặc dữ liệu đang chạy là backup.
- Ít nhất mỗi quý phải phục hồi thử trên cluster/môi trường riêng, kiểm tra collection, index, số bản ghi và một luồng nghiệp vụ chính.
- Ghi lại thời gian backup, snapshot/filename, người thực hiện, thời gian phục hồi và kết quả.
- File CV/media trên dịch vụ lưu trữ bên ngoài phải có phương án kiểm tra và phục hồi riêng.

## 7. Log và giám sát

- Ghi audit log cho đăng nhập thành công/thất bại, khóa tài khoản, đổi mật khẩu, thay đổi hồ sơ, tạo/sửa/xóa job, xem/duyệt/xóa CV và các lần bị từ chối quyền.
- Mỗi audit log cần có actor, role, action, target, kết quả, thời gian, IP/request ID khi phù hợp.
- Không ghi secret hoặc dữ liệu nhạy cảm không cần thiết.
- Log phải có thời hạn lưu, quyền xem giới hạn và cơ chế cảnh báo khi có hành vi bất thường.
- Kiểm tra log sau deploy và khi có cảnh báo từ Cloudflare, Atlas hoặc máy chủ.

## 8. Báo cáo và xử lý sự cố

Mọi nghi ngờ về lộ tài khoản, secret, dữ liệu, mã độc, truy cập trái phép hoặc dịch vụ bất thường phải được báo ngay cho chủ hệ thống theo [quy trình xử lý sự cố](./INCIDENT_RESPONSE.md). Không tự xóa log hoặc phát tán thông tin sự cố ra bên ngoài khi chưa đánh giá.

## 9. Nhận thức bảo mật

- Thành viên mới phải được hướng dẫn trước khi cấp quyền truy cập.
- Tối thiểu mỗi quý rà soát: phishing, mật khẩu/MFA, secret, dữ liệu CV, thiết bị cá nhân, backup và cách báo cáo sự cố.
- Sau mỗi sự cố hoặc thay đổi lớn, tổ chức một buổi nhắc lại ngắn và cập nhật checklist.
- Lưu ngày đào tạo, nội dung, người tham gia và các mục cần khắc phục trong [mẫu theo dõi nhận thức](./SECURITY_AWARENESS.md).

## 10. Rà soát chính sách

Chủ hệ thống rà soát tài liệu ít nhất mỗi 6 tháng, hoặc sớm hơn khi có thay đổi kiến trúc, nhà cung cấp, quy định pháp lý hoặc sự cố. Mọi phiên bản mới phải ghi ngày, người cập nhật và lý do thay đổi.
