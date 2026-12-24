# ITJobs — Backend RESTful API

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-22.x-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/Express.js-5.x-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express.js" />
  <img src="https://img.shields.io/badge/MongoDB-Atlas-47A248?style=for-the-badge&logo=mongodb&logoColor=white" alt="MongoDB" />
  <img src="https://img.shields.io/badge/Docker-Ready-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker" />
  <img src="https://img.shields.io/badge/JWT-HS256-000000?style=for-the-badge&logo=jsonwebtokens&logoColor=white" alt="JWT" />
  <img src="https://img.shields.io/badge/Cloudinary-Integrated-3448C5?style=for-the-badge&logo=cloudinary&logoColor=white" alt="Cloudinary" />
</p>

Backend RESTful API cho nền tảng tuyển dụng việc làm IT trực tuyến (**ITJobs**), được xây dựng trên nền tảng **Node.js, Express.js 5 (ES Modules)**, kết nối cơ sở dữ liệu **MongoDB Atlas (Mongoose 9)** và lưu trữ file media trên **Cloudinary**.

---

## 📑 Mục lục
- [1. Kiến trúc & Công nghệ](#1-kiến-trúc--công-nghệ)
- [2. Cấu trúc thư mục](#2-cấu-trúc-thư-mục)
- [3. Tính năng & Bảo mật](#3-tính-năng--bảo-mật)
- [4. Cài đặt & Khởi chạy](#4-cài-đặt--khởi-chạy)
  - [Chạy với Node.js](#cách-1-chạy-trực-tiếp-với-nodejs)
  - [Chạy với Docker](#cách-2-chạy-với-docker-khuyên-dùng-cho-production)
- [5. Biến môi trường (.env)](#5-biến-môi-trường-env)
- [6. Danh sách API Endpoints](#6-danh-sách-api-endpoints)
- [7. Hướng dẫn Triển khai Production](#7-hướng-dẫn-triển-khai-production)

---

## 1. Kiến trúc & Công nghệ

- **Runtime:** Node.js `>= 22.0.0` (ES Modules)
- **Framework:** Express.js `5.2.1`
- **Database:** MongoDB Atlas (Mongoose `9.x`)
- **Authentication:** JSON Web Token (JWT) qua `httpOnly`, `secure`, `sameSite: "lax"` Cookie + **đăng nhập 2 lớp (OTP email)**
- **Session security:** `tokenVersion` thu hồi token ngay khi đổi mật khẩu, khoá tài khoản sau 5 lần sai
- **Media Storage:** Cloudinary (Multer Cloudinary Storage)
- **Validation & Sanitization:** Joi, MongoDB body sanitization chống NoSQL Injection
- **Security:** Helmet, Express Rate Limit, CORS Whitelist, signed CSRF tokens + SameSite cookies
- **Containerization:** Docker Multi-stage Build (`node:22-alpine`), Non-root user `node`, `dumb-init`

---

## 2. Cấu trúc thư mục

```text
Product_JOB_BE_JS/
├── config/                  # Cấu hình kết nối CSDL (database.js)
├── controller/              # Xử lý logic nghiệp vụ API
│   ├── admin.controller.js  # Quản trị: dashboard, tài khoản, kiểm duyệt tin, đơn nạp, sổ cái credit
│   ├── admin.helpers.js     # Helper dùng chung cho controller quản trị
│   ├── auth.controller.js   # Kiểm tra token phiên (user/company/admin), đăng xuất
│   ├── city.controller.js   # Danh mục tỉnh/thành phố
│   ├── company.controller.js# Nghiệp vụ Nhà tuyển dụng & Quản lý hồ sơ CV
│   ├── job.controller.js    # Chi tiết việc làm & Ứng tuyển CV
│   ├── search.controller.js # Tìm kiếm & lọc đa điều kiện (kỹ năng, địa điểm, lương)
│   └── user.controller.js   # Đăng ký, đăng nhập, cập nhật hồ sơ Ứng viên
├── helper/                  # Cấu hình Cloudinary & Multer Storage
├── middleware/              # Các tầng bảo vệ request
│   ├── auth.middleware.js   # Xác thực JWT Token & phân quyền User/Company/Admin (RBAC)
│   ├── rateLimit.middleware.js # Giới hạn tần suất request (chống DDoS/Brute-force)
│   ├── sanitize.middleware.js  # Lọc NoSQL injection trong body
│   ├── upload.middleware.js    # Kiểm tra kích thước và định dạng file upload
│   └── validateObjectId.middleware.js # Kiểm tra tính hợp lệ của MongoDB ObjectId
├── model/                   # Mongoose Schemas (AccountUser, AccountCompany, AccountAdmin, Job, CV, City, ...)
├── router/                  # Định tuyến API
│   ├── admin.route.js
│   ├── auth.route.js
│   ├── city.route.js
│   ├── company.route.js
│   ├── index.route.js       # Router tổng hợp
│   ├── job.route.js
│   ├── search.route.js
│   ├── user.route.js
│   └── wallet.route.js
├── scripts/                 # Script tiện ích (vd: seed-admin.js tạo tài khoản quản trị)
├── validates/               # Schema validation bằng Joi
├── docs/                    # Chính sách bảo mật, xử lý sự cố, nhận thức bảo mật
├── .dockerignore            # Loại bỏ file thừa khi build Docker
├── .env.example             # File mẫu biến môi trường
├── Dockerfile               # Dockerfile multi-stage production
├── docker-compose.yml       # Docker Compose khởi chạy độc lập
├── index.js                 # Điểm khởi chạy server Express
└── package.json
```

---

## 3. Tính năng & Bảo mật

Hệ thống được thiết kế theo các tiêu chuẩn bảo mật OWASP:

| # | Biện pháp | Công cụ / Thực hiện | Ngăn chặn |
|---|---|---|---|
| 1 | **Mã hóa mật khẩu** | `bcryptjs` (salt 10) | Rò rỉ mật khẩu người dùng |
| 2 | **Xác thực JWT an toàn** | Cookie `httpOnly`, `secure`, `sameSite` | Đánh cắp token qua tấn công XSS |
| 3 | **Cố định thuật toán ký** | Thuật toán `HS256` cố định | Lỗ hổng `alg: none` JWT |
| 4 | **Bảo vệ HTTP Header** | `helmet` (CSP, X-Frame-Options...) | Clickjacking, MIME-sniffing |
| 5 | **Chống NoSQL Injection** | Sanitize loại bỏ các operator `$gt`, `$ne`, `$regex` | Khai thác cơ sở dữ liệu MongoDB |
| 6 | **Giới hạn tốc độ request** | `express-rate-limit` | Tấn công Brute-force & DDoS |
| 7 | **Kiểm tra dữ liệu đầu vào** | `Joi` schema validation | Dữ liệu rác, sai kiểu dữ liệu |
| 8 | **Chống Mass-Assignment** | Whitelist các field cho phép cập nhật | Ghi đè quyền hạn `role`, `email`, `_id` |
| 9 | **Kiểm tra upload nghiêm ngặt** | Giới hạn dung lượng và đuôi file hợp lệ | Tải lên mã độc / Web shell |
| 10 | **CORS Whitelist** | Chỉ chấp nhận domain Frontend được khai báo | Truy cập trái phép từ domain lạ |
| 11 | **Bảo mật Container** | Non-root user `node`, `dumb-init` PID 1 | Container escape & lỗi Zombie process |
| 12 | **Đăng nhập 2 lớp (MFA)** | OTP 8 số gửi qua email, băm bcrypt, hạn 5 phút, dùng một lần | Chiếm tài khoản khi mật khẩu bị lộ |
| 13 | **Khoá theo tài khoản** | 5 lần sai liên tiếp => khoá 15 phút (`loginAttempts`, `lockUntil`) | Brute-force đổi IP để né rate limit |
| 14 | **Thu hồi phiên (tokenVersion)** | JWT mang `tv`, so với DB mỗi request; đổi mật khẩu => tăng `tv` | Token bị đánh cắp vẫn dùng được sau khi đổi mật khẩu |
| 15 | **Tách mục đích token** | `purpose`: `reset` / `2fa-pending` / (rỗng = phiên thật) | Dùng lẫn token giữa các luồng |
| 16 | **Chống XSS (Stored + Reflected)** | `helper/sanitize.helper.js` + `middleware/sanitize.middleware.js`: allowlist thẻ, bỏ `on*`, chặn `javascript:`/`data:`, escape email | Chèn mã vào mô tả việc làm / tên công ty (FE render bằng `dangerouslySetInnerHTML`) |
| 17 | **CSP chặt + HSTS** | `helmet` với `default-src 'none'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY` | Lớp chặn cuối nếu payload lọt qua; clickjacking, SSL-strip |
| 18 | **Tách vai trò quản trị (RBAC)** | Collection riêng `accounts-admin`, JWT `role: "admin"`, `verifyTokenAdmin` + `requirePermission` theo từng route | Ứng viên/công ty gọi API quản trị, hoặc quản trị viên thiếu quyền thực hiện thao tác nhạy cảm |

### Luồng đăng nhập 2 lớp

```text
POST /user/login  (hoặc /company/login)
  ├─ Sai mật khẩu  → tăng loginAttempts; đủ 5 lần ⇒ khoá 15 phút
  └─ Đúng mật khẩu
       ├─ Kiểm tra lockUntil trước, đang khoá thì chặn luôn
       ├─ Xoá loginAttempts, sinh OTP 8 số, băm bcrypt, lưu hạn 5 phút
       ├─ Gửi OTP qua email
       └─ Đặt cookie TẠM `pending2fa` (10 phút, purpose="2fa-pending")

POST /user/verify-2fa   (gửi kèm cookie pending2fa)
  ├─ OTP sai  → tăng attempts; quá 5 lần ⇒ xoá mã, buộc đăng nhập lại
  └─ OTP đúng → xoá mã, phát cookie phiên `token` thật (mang `tv`)
```

> Cookie `pending2fa` **không phải** phiên đăng nhập: mọi middleware bảo vệ đều
> từ chối nó vì có `purpose`. Nhờ vậy kẻ có mật khẩu mà không đọc được email
> vẫn không vào được bất kỳ API nào.


---

## 4. Cài đặt & Khởi chạy

### Yêu cầu hệ thống
- **Node.js** `>= 18.0.0` (Khuyên dùng Node 22)
- **MongoDB** (MongoDB Atlas URI hoặc MongoDB 7 local)

### Cách 1: Chạy trực tiếp với Node.js

1. **Cài đặt thư viện:**
   ```bash
   npm install
   ```

2. **Cấu hình biến môi trường:**
   Tạo file `.env` từ `.env.example`:
   ```bash
   cp .env.example .env
   # Sửa các thông số trong .env (xem mục 5)
   ```

3. **Khởi chạy ứng dụng:**
   ```bash
   # Chế độ phát triển (auto-reload):
   npm run dev

   # Chế độ thông thường:
   npm start
   ```
   Server sẽ lắng nghe tại: `http://localhost:4000`

---

### Cách 2: Chạy với Docker (Khuyên dùng cho Production)

Backend đã được đóng gói sẵn Docker multi-stage tối ưu với Alpine Linux:

```bash
# 1. Build và chạy container ngầm:
docker compose up -d --build

# 2. Xem log ứng dụng:
docker compose logs -f

# 3. Kiểm tra trạng thái và Healthcheck:
docker compose ps

# 4. Tắt container:
docker compose down
```

---

## 5. Biến môi trường (.env)

Sao chép `.env.example` thành `.env` và điền các giá trị thực tế:

```ini
# Cổng chạy server
PORT=4000

# development | production
NODE_ENV=production

# Chuỗi kết nối MongoDB Atlas
DATABASE=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/<database>

# Khóa bí mật ký JWT - bắt buộc trùng khớp với Frontend
JWT_SECRET=your_super_secret_jwt_key_at_least_32_chars

# Domain Frontend được phép gọi API (cách nhau bởi dấu phẩy nếu có nhiều domain)
CORS_ORIGIN=https://devjobs.click,https://www.devjobs.click

# Cloudinary (Quản lý ảnh công ty và avatar ứng viên)
cloud_name=your_cloud_name
api_key_image=your_api_key
api_secret_image=your_api_secret

# VNPay — nạp credit cho nhà tuyển dụng
VNP_TMN_CODE=your_vnpay_tmn_code
VNP_HASH_SECRET=your_vnpay_hash_secret
VNP_URL=https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html
VNP_RETURN_URL=http://localhost:4000/company/wallet/vnpay-return
VNP_IPN_URL=https://api.devjobs.click/company/wallet/vnpay-ipn
FRONTEND_URL=http://localhost:3000

# Tùy chọn: URL API QueryDR đối soát VNPay (trống => tự suy ra theo VNP_URL)
VNP_QUERY_URL=

# Cron trừ credit đẩy tin theo ngày
BOOST_CRON_ENABLED=true
BOOST_CRON_INTERVAL_MS=60000

# Cron bảo trì: nhắc sắp hết hạn + đối soát/hủy đơn nạp pending quá hạn
MAINTENANCE_CRON_ENABLED=true
MAINTENANCE_CRON_INTERVAL_MS=60000
JOB_EXPIRY_NOTICE_HOURS=72
BOOST_EXPIRY_NOTICE_HOURS=24
TOPUP_PENDING_EXPIRE_MINUTES=30

# Email thông báo cho nhà tuyển dụng (cùng cấu hình với email OTP)
EMAIL_USER=
EMAIL_PASS=
```

### Ví credit nhà tuyển dụng (employer-only)

- Ứng viên hoàn toàn miễn phí; chỉ nhà tuyển dụng trả credit. `1 credit = 1.000đ`.
- Gói nạp VNPay: 99.000đ → 100 credit, 199.000đ → 220, 499.000đ → 580, 999.000đ → 1.250.
- Đăng tin: 30 ngày = 49 credit, 60 ngày = 79 credit (không hoàn khi gỡ tin).
- Đẩy tin lên TOP (xếp trước tin thường trên home/search/trang công ty, cùng đẩy thì `boostStartedAt` mới hơn trước):
  - Theo ngày: 15 credit/ngày, trừ ngay ngày đầu, cron trừ tiếp mỗi ngày; gỡ là dừng ngay, không hoàn.
  - Trả trước: 7 ngày = 79 credit, 30 ngày = 249 credit; gỡ giữa kỳ hoàn **50%** giá trị những ngày chưa dùng vào ví credit (không hoàn tiền mặt).
  - Hết hạn / bị gỡ vì vi phạm: không hoàn. Hết credit khi cron trừ: tự dừng đẩy + tạo thông báo.
- "Gỡ tin" (`DELETE /company/job/delete/:id`) là ẩn mềm (`status: "removed"`), giữ dữ liệu, dừng trừ đẩy ngày và hoàn 50% nếu đang đẩy trả trước.
- Mọi biến động số dư đều ghi sổ cái `CreditTransaction`; trừ credit dùng `findOneAndUpdate` có điều kiện `balance >= amount` nên không bao giờ âm ví.
- **Đơn nạp credit**: trạng thái `pending → paid / failed / cancelled`. Đơn `pending` quá 30 phút (`TOPUP_PENDING_EXPIRE_MINUTES`) bị cron bảo trì tự hủy; trước khi hủy hệ thống đối soát VNPay QueryDR để không bỏ sót đơn đã thanh toán. Tiền về muộn (IPN hoặc đối soát) vẫn chuyển đơn sang `paid` và cộng credit idempotent. Nhà tuyển dụng xem lịch sử đơn, bấm "Kiểm tra thanh toán" (QueryDR) và gửi lại biên nhận qua email.
- **Email thông báo** (không làm lỗi luồng nghiệp vụ nếu SMTP lỗi/chưa cấu hình): nạp credit thành công (kèm biên nhận), tin sắp hết hạn (72h), gói đẩy TOP sắp hết hạn (24h), số dư thấp (≤ 20 credit, tối đa 1 lần/24h), CV mới ứng tuyển, ứng viên phản hồi lời mời.
- Cron bảo trì: `MAINTENANCE_CRON_ENABLED`, `MAINTENANCE_CRON_INTERVAL_MS` (mặc định 60 giây).
- Test: `npm run test:credits`, `npm run test:notifications`, `npm run test:topup-orders`; test tích hợp cần MongoDB local với `TEST_MONGO_URI=... npm run test:credits:integration`, `test:notifications:integration`, `test:topup-orders:integration`.

### Khu vực quản trị (Admin)

- **Tài khoản quản trị tách riêng** ở collection `accounts-admin`, không dùng chung với ứng viên/nhà tuyển dụng. Token quản trị có `role: "admin"` nên không gọi được API ứng viên/công ty và ngược lại. Mỗi request, `verifyTokenAdmin` đọc lại tài khoản trong DB để kiểm tra `isActive` và `tokenVersion`.
- **Tạo tài khoản quản trị đầu tiên** (mật khẩu tối thiểu 8 ký tự, không lưu vào git):
  ```bash
  ADMIN_EMAIL=admin@yourdomain.com ADMIN_PASSWORD='MatKhauManh123!' ADMIN_NAME='Quản trị viên' ADMIN_ROLE=super_admin npm run seed:admin
  ```
  Chạy lại script với cùng email sẽ cập nhật tên/mật khẩu/role, mở khoá và thu hồi mọi phiên cũ. Role hợp lệ: `super_admin`, `admin`, `moderator`, `accountant`.
- **Phân quyền RBAC** (`config/admin.js`, kiểm tra ở từng route bằng `requirePermission`):
  - `super_admin`, `admin`: toàn bộ quyền.
  - `moderator`: xem dashboard, xem tài khoản/công ty, xem tin, gỡ/khôi phục tin, xem đơn nạp, xem sổ cái credit; **không** được khoá tài khoản, đối soát VNPay, cộng credit thủ công hay xem audit log.
  - `accountant`: dashboard, xem tài khoản/công ty/tin, xem + đối soát đơn nạp, xem sổ cái + cộng credit thủ công; **không** được kiểm duyệt tin hay khoá tài khoản.
- **Nghiệp vụ chính**:
  - Khoá/mở khoá tài khoản ứng viên & nhà tuyển dụng (`isActive`, `lockedAt`, `lockedReason`, `lockedBy`); khoá sẽ tăng `tokenVersion` để thu hồi phiên ngay và chặn đăng nhập.
  - Gỡ tin vi phạm (`removedBy: "admin"`, lưu lý do, dừng đẩy TOP ngay, **không hoàn credit đăng tin/đẩy tin**), tạo thông báo in-app, ghi audit; khôi phục tin admin đã gỡ nếu còn hạn (gói đẩy TOP không tự bật lại). Tin do nhà tuyển dụng tự gỡ hoặc đã hết hạn thì không khôi phục.
  - Đối soát VNPay đơn lẻ/hàng loạt đơn `pending`; xem chi tiết đơn kèm giao dịch sổ cái.
  - Cộng credit thủ công (`admin_refund`) có lý do, `idempotencyKey` chống trùng, thông báo cho công ty và ghi audit.
  - Mọi thao tác nhạy cảm được ghi vào `admin-audit-logs` (xem qua `GET /admin/audit-logs`).
- Test: `npm run test:admin`; test tích hợp cần MongoDB local: `TEST_MONGO_URI=... npm run test:admin:integration`.

---

## 6. Danh sách API Endpoints

### 🔐 Xác thực & Phiên làm việc (Auth)
| Phương thức | Endpoint | Quyền hạn | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/auth/check` | Public | Xác thực token cookie & trả thông tin người dùng |
| `GET` | `/auth/csrf` | Public | Nhận CSRF token cùng cookie host-only; không cache |
| `POST` | `/auth/logout` | CSRF | Xóa cookie token; GET/HEAD trả 405 |

### 👤 Ứng viên (User)
| Phương thức | Endpoint | Quyền hạn | Mô tả |
| :--- | :--- | :--- | :--- |
| `POST` | `/user/register` | Public | Đăng ký tài khoản ứng viên |
| `POST` | `/user/login` | Public | **Bước 1/2**: kiểm mật khẩu, gửi mã OTP 8 số về email |
| `POST` | `/user/verify-2fa` | Public + cookie `pending2fa` | **Bước 2/2**: nhập OTP, nhận cookie phiên `token` |
| `POST` | `/user/resend-2fa` | Public + cookie `pending2fa` | Gửi lại mã xác minh (mã cũ bị vô hiệu) |
| `PATCH` | `/user/profile` | User | Cập nhật thông tin cá nhân & avatar |
| `GET` | `/user/cv/list` | User | Danh sách các hồ sơ CV đã nộp |

### 🏢 Doanh nghiệp / Nhà tuyển dụng (Company)
| Phương thức | Endpoint | Quyền hạn | Mô tả |
| :--- | :--- | :--- | :--- |
| `POST` | `/company/register` | Public | Đăng ký tài khoản nhà tuyển dụng |
| `POST` | `/company/login` | Public | **Bước 1/2**: kiểm mật khẩu, gửi mã OTP 8 số về email |
| `POST` | `/company/verify-2fa` | Public + cookie `pending2fa` | **Bước 2/2**: nhập OTP, nhận cookie phiên `token` |
| `POST` | `/company/resend-2fa` | Public + cookie `pending2fa` | Gửi lại mã xác minh |
| `PATCH` | `/company/profile` | Company | Cập nhật thông tin công ty & logo |
| `POST` | `/company/job/create` | Company | Đăng tin tuyển dụng mới (30/60 ngày, trừ 49/79 credit từ ví) kèm tối đa 8 ảnh |
| `GET` | `/company/job/list` | Company | Danh sách tin đã đăng + số dư ví, trạng thái hạn/đẩy TOP (phân trang) |
| `GET` | `/company/job/edit/:id` | Company | Lấy thông tin tin tuyển dụng để chỉnh sửa |
| `PATCH` | `/company/job/edit/:id` | Company | Cập nhật thông tin tin tuyển dụng |
| `POST` | `/company/job/boost/:id` | Company | Đẩy tin lên TOP (`packageId`: `daily` \| `prepaid7` \| `prepaid30`) |
| `DELETE` | `/company/job/boost/:id` | Company | Gỡ đẩy TOP (gói trả trước hoàn 50% giá trị ngày chưa dùng) |
| `DELETE` | `/company/job/delete/:id` | Company | Gỡ tin (ẩn mềm, dừng trừ đẩy ngày, hoàn 50% nếu đang đẩy trả trước) |
| `GET` | `/company/wallet` | Company | Số dư ví credit, số thông báo chưa đọc và bảng giá |
| `POST` | `/company/wallet/topup` | Company | Tạo đơn nạp credit và trả URL thanh toán VNPay |
| `GET` | `/company/wallet/orders` | Company | Lịch sử đơn nạp credit (phân trang, lọc `status`, đếm theo trạng thái, tổng đã thanh toán) |
| `GET` | `/company/wallet/orders/:id` | Company | Chi tiết đơn nạp kèm giao dịch sổ cái |
| `POST` | `/company/wallet/orders/:id/reconcile` | Company | Đối soát đơn với VNPay QueryDR; tự cộng credit nếu VNPay xác nhận đã thanh toán |
| `POST` | `/company/wallet/orders/:id/receipt` | Company | Gửi lại email biên nhận cho đơn đã thanh toán |
| `GET` | `/company/wallet/vnpay-return` | Public (chữ ký VNPay) | VNPay redirect về: xác minh, cộng credit idempotent rồi chuyển về FE `/company-manage/wallet` |
| `GET` | `/company/wallet/vnpay-ipn` | Public (chữ ký VNPay) | IPN server-to-server của VNPay (RspCode 00/01/02/04/97/99) |
| `GET` | `/company/wallet/transactions` | Company | Lịch sử biến động credit (phân trang) |
| `GET` | `/company/wallet/notifications` | Company | Thông báo của công ty (vd: dừng đẩy tin do hết credit) |
| `PATCH` | `/company/wallet/notifications/read-all` | Company | Đánh dấu tất cả thông báo đã đọc |
| `GET` | `/company/cv/list` | Company | Danh sách hồ sơ ứng viên nộp vào công ty |
| `GET` | `/company/cv/detail/:id` | Company | Xem chi tiết CV, không thay đổi dữ liệu |
| `PATCH` | `/company/cv/detail/:id` | Company + CSRF | Xem chi tiết và đánh dấu CV đã xem |
| `PATCH` | `/company/cv/change-status` | Company | Phê duyệt hoặc từ chối hồ sơ ứng viên |
| `DELETE` | `/company/cv/delete/:id` | Company | Xóa hồ sơ ứng viên |

### 💼 Việc làm & Tìm kiếm (Public)
| Phương thức | Endpoint | Quyền hạn | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/job/detail/:id` | Public | Xem chi tiết việc làm & thông tin công ty |
| `POST` | `/job/apply` | Public | Nộp hồ sơ ứng tuyển kèm file CV (.pdf, .doc, .docx) |
| `GET` | `/search` | Public | Tìm kiếm việc làm đa tiêu chí (keyword, city, level...) |
| `GET` | `/company/list` | Public | Danh sách công ty công khai (phân trang) |
| `GET` | `/company/detail/:id` | Public | Chi tiết hồ sơ công ty và các job đang tuyển |
| `GET` | `/city/list` | Public | Lấy danh mục tỉnh / thành phố |

### 🛡️ Quản trị (Admin)
| Phương thức | Endpoint | Quyền hạn | Mô tả |
| :--- | :--- | :--- | :--- |
| `POST` | `/admin/login` | Public (rate limit + khoá tài khoản) | Đăng nhập quản trị, phát cookie phiên `token` role `admin` |
| `POST` | `/admin/logout` | CSRF | Đăng xuất quản trị (xoá cookie phiên) |
| `GET` | `/admin/me` | Admin | Thông tin quản trị viên hiện tại + danh sách quyền |
| `GET` | `/admin/dashboard` | `dashboard:view` | Doanh thu theo tổng/ngày/tháng/gói, số đơn theo trạng thái, credit đã bán/đã dùng/đã hoàn, top công ty, số liệu tài khoản/tin |
| `GET` | `/admin/users` | `accounts:read` | Danh sách ứng viên (tìm kiếm, lọc `status=active\|locked`, phân trang) |
| `GET` | `/admin/users/:id` | `accounts:read` | Chi tiết tài khoản ứng viên |
| `PATCH` | `/admin/users/:id/lock` | `accounts:manage` | Khoá tài khoản ứng viên (body `reason`), thu hồi phiên |
| `PATCH` | `/admin/users/:id/unlock` | `accounts:manage` | Mở khoá tài khoản ứng viên |
| `GET` | `/admin/companies` | `accounts:read` | Danh sách nhà tuyển dụng kèm số dư ví và số tin |
| `GET` | `/admin/companies/:id` | `accounts:read` | Chi tiết nhà tuyển dụng + ví + thống kê đơn/tin + giao dịch gần đây |
| `PATCH` | `/admin/companies/:id/lock` | `accounts:manage` | Khoá tài khoản nhà tuyển dụng (body `reason`), thu hồi phiên |
| `PATCH` | `/admin/companies/:id/unlock` | `accounts:manage` | Mở khoá tài khoản nhà tuyển dụng |
| `GET` | `/admin/jobs` | `jobs:read` | Danh sách tin (tìm kiếm, lọc `status=all\|active\|expired\|removed\|boosted`, `companyId`, phân trang) |
| `GET` | `/admin/jobs/:id` | `jobs:read` | Chi tiết tin + công ty + giao dịch credit liên quan |
| `POST` | `/admin/jobs/:id/remove` | `jobs:moderate` | Gỡ tin vi phạm (body `reason`), dừng đẩy TOP, **không hoàn credit**, thông báo + audit |
| `POST` | `/admin/jobs/:id/restore` | `jobs:moderate` | Khôi phục tin do admin gỡ (nếu còn hạn) |
| `GET` | `/admin/orders` | `orders:read` | Danh sách đơn nạp toàn hệ thống (lọc `status`, `reconcileStatus`, `companyId`, `keyword`, `from`, `to`) |
| `GET` | `/admin/orders/:id` | `orders:read` | Chi tiết đơn nạp + công ty + giao dịch sổ cái |
| `POST` | `/admin/orders/:id/reconcile` | `orders:reconcile` | Đối soát một đơn với VNPay QueryDR |
| `POST` | `/admin/orders/reconcile-pending` | `orders:reconcile` | Đối soát hàng loạt đơn đang `pending` (body `limit`, `olderThanMinutes`) |
| `GET` | `/admin/credits/transactions` | `credits:read` | Sổ cái credit toàn hệ thống (lọc `type`, `direction`, `companyId`, `keyword`, `from`, `to`) |
| `POST` | `/admin/credits/refund` | `credits:refund` | Cộng credit thủ công (body `companyId`, `credits`, `reason`, `idempotencyKey?`), ghi `admin_refund` + thông báo + audit |
| `GET` | `/admin/audit-logs` | `audit:read` | Nhật ký thao tác quản trị (lọc `action`, `targetType`, `adminId`) |

---

## 7. Hướng dẫn Triển khai Production

Mọi `POST`/`PUT`/`PATCH`/`DELETE` cần cookie và header `X-CSRF-Token` lấy từ
`GET /auth/csrf`. FE đã xử lý trong `src/lib/api-fetch.ts`. Deploy FE và BE cùng
đợt; client cũ chưa gửi token sẽ nhận 403. Xem [hướng dẫn CSRF và local-db](docs/SECURITY_HARDENING.md).

1. Đặt `NODE_ENV=production` để bật các cờ bảo mật `secure` cho Cookie và `trust proxy` cho Express Rate Limit.
2. Thiết lập Nginx Reverse Proxy chuyển tiếp domain `api.yourdomain.com` vào `http://127.0.0.1:4000`.
3. Bật SSL/TLS (Let's Encrypt / Cloudflare Full Strict) để mã hóa toàn bộ dữ liệu truyền tải.
