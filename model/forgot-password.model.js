import mongoose from "mongoose";

/**
 * Yêu cầu đặt lại mật khẩu.
 *
 * Không lưu OTP dạng plaintext: nếu DB bị đọc thì kẻ tấn công đổi được mật khẩu
 * của mọi tài khoản đang trong luồng quên mật khẩu. `otpHash` là bcrypt của mã
 * 8 số, `expiresAt` là mốc hết hạn tuyệt đối để TTL index tự dọn.
 *
 * Các trường `attempts` / `resendCount` phục vụ chống brute force OTP và chống
 * spam gửi mail, vì rate limit theo IP không chặn được kẻ dùng nhiều IP.
 */
const schema = new mongoose.Schema(
  {
    email: { type: String, required: true, index: true },
    otpHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    // Số lần nhập sai. Quá 5 lần thì yêu cầu mã mới.
    attempts: { type: Number, default: 0 },
    // Số lần đã dùng mã này để đổi mật khẩu thành công (chống dùng lại).
    usedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// MongoDB tự xoá document khi hết hạn (TTL). Không thay thế được việc kiểm tra
// expiresAt trong code vì TTL chạy nền mỗi ~60 giây.
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ForgotPassword = mongoose.model(
  "ForgotPassword",
  schema,
  "forgot-password"
);

export default ForgotPassword;
