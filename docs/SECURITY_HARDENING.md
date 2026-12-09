# CSRF, dependencies và môi trường local

## CSRF và logout

- `GET /auth/csrf` trả `{ code: "success", csrfToken }`, đặt cookie HttpOnly host-only, `Cache-Control: no-store`.
- Mọi `POST`, `PUT`, `PATCH`, `DELETE` phải gửi cookie và header `X-CSRF-Token`.
- Token có HMAC, gắn với browser ID và cookie `token`, `pending2fa`, `resetToken`. Sau thay đổi cookie, lấy token mới.
- Production dùng cookie `__Host-` + Secure; localhost chỉ chạy HTTP khi `NODE_ENV=development`.
- `CSRF_SECRET` có thể đặt riêng, tối thiểu 32 byte ngẫu nhiên. Nếu chưa đặt, khóa CSRF được dẫn xuất riêng từ `JWT_SECRET`.
- `CORS_ORIGIN` chỉ liệt kê chính xác origin được phép. Production không tự cho localhost; không thêm domain không tin cậy.
- `POST /auth/logout` có CSRF; `GET`/`HEAD` trả 405 và không xóa cookie.
- `GET /company/cv/detail/:id` chỉ đọc; `PATCH` cùng URL đánh dấu đã xem sau kiểm tra chủ sở hữu.
- FE và BE phải triển khai cùng đợt. FE cũ/client API chưa gửi token sẽ bị 403; không tắt CSRF để khắc phục.

Ví dụ kiểm tra bằng curl (cookie jar chỉ dùng cho test):

```sh
base=http://localhost:4000
jar=$(mktemp)
token=$(curl -fsS -c "$jar" "$base/auth/csrf" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).csrfToken')
curl -i -b "$jar" -H "X-CSRF-Token: $token" -X POST "$base/auth/logout"
rm -f "$jar"
```

Gọi POST không có header phải trả 403; GET logout phải trả 405. Trên trình duyệt,
Network phải hiện GET `/auth/csrf` trước mutation và header `X-CSRF-Token` trong
request. Token/secret/cookie không được đưa vào log hoặc ảnh chụp công khai.

## MongoDB local (không ảnh hưởng Atlas)

Production compose chỉ có API. Mongo và Mongo Express ở file opt-in riêng:

```sh
docker compose -f docker-compose.yml -f docker-compose.local.yml --profile local-db up -d mongo mongo-express
```

Trước khi chạy, đặt các biến sau trong môi trường hoặc `.env` (không commit):

- `MONGO_ROOT_USER`, `MONGO_ROOT_PASSWORD`
- `MONGO_EXPRESS_USER`, `MONGO_EXPRESS_PASSWORD` (mật khẩu riêng với DB)
- `MONGO_EXPRESS_COOKIE_SECRET`, `MONGO_EXPRESS_SESSION_SECRET` (mỗi khóa ít nhất 32 byte ngẫu nhiên)

Thiếu biến/rỗng thì Compose từ chối chạy. Không có mật khẩu mặc định. Cổng 27017
và 8081 chỉ bind `127.0.0.1`; Mongo Express bắt buộc Basic Auth. Hai dịch vụ dùng
network riêng. API local có thể kết nối Mongo qua cổng loopback của host; API
production tiếp tục dùng `DATABASE` Atlas hiện có. Volume `mongo_data` được giữ
nguyên tên; đổi env không tự đổi user/password của volume đã khởi tạo.

## Bản vá và kiểm tra

Cloudinary SDK 2.x được dùng trực tiếp qua Multer storage engine nội bộ, giữ
`path`, `filename`, `size`; hỗ trợ ảnh/PDF/Word và cleanup đúng resource type.
Không còn adapter `multer-storage-cloudinary` yêu cầu SDK cũ. Mongoose được nâng
trong nhánh 9.x, kéo theo MongoDB driver đã vá. Bản vá minimatch cho nodemon được
giới hạn trong dependency này.

```sh
npm ci
npm run test:security
node test/xss.sanitize.test.js
node test/xss.middleware.test.js
npm audit
```

Test security dùng HTTP loopback, file giả và model/SDK mock, không kết nối
MongoDB thật hay gửi email/upload tới Cloudinary. Kiểm thử upload với tài khoản
Cloudinary thật cần thực hiện trên staging trước khi phát hành.
