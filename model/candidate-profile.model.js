import mongoose from "mongoose";
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from "../config/currency.js";

/**
 * Hồ sơ tìm việc RIÊNG của ứng viên (collection `candidate-profiles`).
 *
 * Cố ý tách khỏi `accounts-user`: hồ sơ này do ứng viên tự nguyện công khai
 * trong phạm vi tìm kiếm của nhà tuyển dụng, nên KHÔNG chứa email, số điện
 * thoại, mật khẩu, token hay file CV. Tài khoản cũ không có document ở đây
 * nghĩa là chưa tham gia tính năng và không xuất hiện trong tìm kiếm.
 */
const schema = new mongoose.Schema(
  {
    /* Liên kết 1-1 với `accounts-user`. Unique index chặn hai hồ sơ cho cùng
       một tài khoản khi hai request lưu gửi song song. */
    userId: { type: String, unique: true, index: true },
    headline: String,
    summary: String,
    technologies: [String],
    position: String,
    yearsExperience: { type: Number, default: 0 },
    /* ID thành phố theo quy ước hiện có (City._id dạng string) */
    city: String,
    workingForm: String,
    /* Mức lương mong muốn: lưu SỐ TIỀN GỐC + currency, không quy đổi và không
       ghi đè bằng tỷ giá. Dùng chung allowlist tiền tệ của project. */
    expectedSalaryMin: { type: Number, default: 0 },
    expectedSalaryMax: { type: Number, default: 0 },
    expectedSalaryCurrency: {
      type: String,
      enum: SUPPORTED_CURRENCIES,
      default: DEFAULT_CURRENCY,
    },
    /* Mặc định FALSE: không tự công khai hồ sơ của tài khoản cũ. */
    isDiscoverable: { type: Boolean, default: false },
  },
  {
    timestamps: true,
  }
);

/* Index phục vụ truy vấn thật của trang tìm ứng viên / đề xuất. */
schema.index({ isDiscoverable: 1, updatedAt: -1, _id: -1 });
schema.index({ isDiscoverable: 1, technologies: 1 });
schema.index({ isDiscoverable: 1, city: 1 });
schema.index({ isDiscoverable: 1, position: 1 });
schema.index({ isDiscoverable: 1, workingForm: 1 });

const CandidateProfile = mongoose.model(
  "CandidateProfile",
  schema,
  "candidate-profiles"
);

export default CandidateProfile;
