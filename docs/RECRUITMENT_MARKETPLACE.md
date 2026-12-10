# Tuyển dụng hai chiều (Marketplace)

Tài liệu ngắn cho tính năng công ty tìm ứng viên và ứng viên tìm công ty.
Hồ sơ tìm việc **tách biệt hoàn toàn** với collection `cvs` (CV ứng tuyển theo job).

## 1. Collection mới

### `candidate-profiles` (model `CandidateProfile`)

| Field | Ghi chú |
| --- | --- |
| `userId` | Unique. Liên kết `accounts-user._id`. Lấy từ phiên đăng nhập. |
| `headline` | Chức danh mong muốn (≤ 120 ký tự). |
| `summary` | Giới thiệu bản thân, text thuần (≤ 2000). |
| `technologies` | Mảng kỹ năng (≤ 20, mỗi mục ≤ 50). |
| `position` | `intern/fresher/junior/middle/senior/manager`. |
| `yearsExperience` | 0–60. |
| `city` | `cities._id`. |
| `workingForm` | `office/remote/flexible`. |
| `expectedSalaryMin/Max` | Số tiền gốc, không quy đổi. |
| `expectedSalaryCurrency` | Dùng chung allowlist `config/currency.js`. |
| `isDiscoverable` | Mặc định **false**. Chỉ khi true mới xuất hiện với công ty. |
| `createdAt/updatedAt` | Timestamps. |

Index: unique `userId`; `{isDiscoverable, updatedAt, _id}`, `{isDiscoverable, technologies}`,
`{isDiscoverable, city}`, `{isDiscoverable, position}`, `{isDiscoverable, workingForm}`.

Không lưu email, phone, password, token, file CV hay dữ liệu xác thực.

### `recruitment-invitations` (model `RecruitmentInvitation`)

| Field | Ghi chú |
| --- | --- |
| `companyId` | Lấy từ phiên công ty. |
| `userId` | Chủ hồ sơ được mời. |
| `jobId` | Job phải thuộc `companyId`. |
| `message` | Text thuần ≤ 1000 ký tự. |
| `status` | `pending / accepted / declined / withdrawn`. |
| `respondedAt` | Thời điểm ứng viên phản hồi (nếu có). |

Index: unique `{companyId, userId, jobId}` (chặn lời mời trùng), `{companyId, status, createdAt}`,
`{userId, status, createdAt}`.

## 2. API mới

Ứng viên (cookie `token` role `user`):

| Method | Endpoint | Mô tả |
| --- | --- | --- |
| GET | `/user/candidate-profile` | Hồ sơ của chính mình + `missingFields`. |
| PATCH | `/user/candidate-profile` | Lưu nháp; chỉ bật `isDiscoverable` khi đủ field tối thiểu. |
| GET | `/user/recommended-companies` | Công ty đề xuất theo kỹ năng, nhóm không trùng. |
| GET | `/user/invitations` | Hộp thư lời mời. |
| PATCH | `/user/invitations/:id` | `accepted` hoặc `declined`, chỉ lời mời `pending` của chính mình. |

Công ty (cookie `token` role `company`):

| Method | Endpoint | Mô tả |
| --- | --- | --- |
| GET | `/company/candidates` | Tìm ứng viên `isDiscoverable: true` (keyword, technologies, position, workingForm, city, minYears, maxYears, page, limitItems). |
| GET | `/company/candidates/recommended?jobId=` | Ứng viên đề xuất cho job thuộc công ty. |
| GET | `/company/candidates/:id` | Chi tiết hồ sơ công khai; hồ sơ ẩn trả lỗi. |
| GET | `/company/job/options` | Danh sách job của công ty cho form mời. |
| GET | `/company/invitations` | Lời mời đã gửi (lọc status, phân trang). |
| POST | `/company/invitations` | Gửi lời mời (`candidateId`, `jobId`, `message`). |
| PATCH | `/company/invitations/:id` | Rút lời mời `pending` (→ `withdrawn`). |

Nâng cấp tương thích: `GET /company/list` nhận thêm `keyword`, `city` (tên hoặc ID),
`hasJobs`, và trả thêm `page/totalPage/totalRecord`. Response cũ `companyList` giữ nguyên.

## 3. Quy tắc quyền riêng tư

- `isDiscoverable` mặc định false. Tài khoản cũ chưa có hồ sơ sẽ **không** xuất hiện.
- Mọi truy vấn tìm kiếm/đề xuất/chi tiết của công ty đều lọc `isDiscoverable: true` tại backend.
- Tắt hiển thị có hiệu lực ngay với tìm kiếm, đề xuất và truy cập trực tiếp bằng ID.
- DTO công khai chỉ gồm: tên hiển thị, avatar, headline, summary, kỹ năng, cấp bậc,
  kinh nghiệm, thành phố, hình thức làm việc, lương mong muốn. Không có email/phone/file CV/token.
- `userId`/`companyId` luôn lấy từ phiên, không đọc từ body (chống mass-assignment).
- Chấp nhận lời mời **không** tạo CV, không gửi CV, không lộ liên hệ. Ứng viên tự bấm
  “Xem việc” để đi qua luồng ứng tuyển hiện có.
- CV ứng tuyển (`cvs`) giữ nguyên quyền cũ: chỉ công ty sở hữu job tương ứng xem được.

## 4. Cách tính đề xuất (không AI)

**Ứng viên cho công ty** (`/company/candidates/recommended`):

1. Lấy `technologies` của job thuộc công ty.
2. Lọc hồ sơ `isDiscoverable: true` có kỹ năng trùng chính xác sau chuẩn hoá
   (trim, gộp khoảng trắng, lowercase). “React” ≠ “ReactJS”.
3. Điểm: `10 × số kỹ năng trùng + 2 (cùng workingForm) + 1 (cùng position)`.
4. Sắp xếp giảm dần theo điểm, phân trang. Lý do hiển thị dựa trên dữ liệu thật,
   không bịa phần trăm.

**Công ty cho ứng viên** (`/user/recommended-companies`):

1. Lấy kỹ năng từ hồ sơ ứng viên.
2. Tìm job có kỹ năng trùng, nhóm theo `companyId` (không trùng công ty).
3. Mỗi công ty trả `matchedJobCount`, `matchedSkills`, `sampleJob`, lý do dạng
   “Có N vị trí sử dụng …”.
4. Hồ sơ chưa có kỹ năng: trả `needsProfile` + `missingFields` và danh sách
   “khám phá chung” (ghi rõ không phải đề xuất cá nhân).

Lương mong muốn **không** tham gia lọc/so sánh vì chưa có quy tắc so sánh khác
tiền tệ/kỳ trả lương. Số tiền luôn lưu kèm currency gốc.

## 5. Kiểm thử

```bash
# Backend
cd Product_JOB_BE_JS
npm run test:recruitment    # 17 test hành vi của tính năng
npm run test:security
npm run test:currency

# Frontend
cd Product_JOB_FE_NEW_UI_UX
npm run test:security
npm run test:currency
npx tsc --noEmit --incremental false
npm run build
```

Database test dùng mock (`node:test` + `t.mock.method`), không ghi database thật.

## 6. Migration

**Không cần migration.** Collection mới chỉ được tạo khi ứng viên chủ động lưu hồ sơ;
không có script nào bật `isDiscoverable` hàng loạt và không sửa dữ liệu cũ.
Index được Mongoose tạo tự động theo schema khi kết nối.
