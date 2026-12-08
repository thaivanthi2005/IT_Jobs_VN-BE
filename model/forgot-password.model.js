import mongoose from "mongoose";

/**
 * Yêu cầu xác thực bằng mã OTP gửi qua email.
 *
 * Dùng chung cho HAI mục đích, phân biệt bằng trường `purpose`:
 * - `reset`     : đặt lại mật khẩu (quên mật khẩu)
 * - `login-2fa` : bước xác minh thứ hai khi đăng nhập (MFA)
 *
 * Tách theo `purpose` để một mã đang chờ ở luồng quên mật khẩu không thể dùng
 * để hoàn tất đăng nhập, và ngược lại. Index ghép { email, purpose } vì mọi
 * truy vấn đều lọc theo cả hai.
 *
 * Không lưu OTP dạng plaintext: nếu DB bị đọc thì kẻ tấn công đổi được mật khẩu
 * của mọi tài khoản đang trong luồng quên mật khẩu. `otpHash` là bcrypt của mã
 * 8 số, `expiresAt` là mốc hết hạn tuyệt đối để TTL index tự dọn.
 */
const schema = new mongoose.Schema(
  {
    email: { type: String, required: true, index: true },
    // "reset" | "login-2fa"
    purpose: { type: String, required: true, default: "reset", index: true },
    otpHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    // Số lần nhập sai. Quá 5 lần thì yêu cầu mã mới.
    attempts: { type: Number, default: 0 },
    // Số lần đã dùng mã này để đổi mật khẩu thành công (chống dùng lại).
    usedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

// Tra cứu theo cặp { email, purpose } vì mọi truy vấn đều lọc theo cả hai.
// Không đặt `unique` để không làm hỏng bước tạo index khi collection đã có dữ
// liệu cũ trùng nhau; tính duy nhất do code bảo đảm (xoá mã cũ trước khi tạo).
schema.index({ email: 1, purpose: 1 });

// MongoDB tự xoá document khi hết hạn (TTL). Không thay thế được việc kiểm tra
// expiresAt trong code vì TTL chạy nền mỗi ~60 giây.
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ForgotPassword = mongoose.model(
  "ForgotPassword",
  schema,
  "forgot-password"
);

export default ForgotPassword;
