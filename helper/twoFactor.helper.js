import bcrypt from "bcryptjs";
import ForgotPassword from "../model/forgot-password.model.js";
import { sendMail, generateOtp } from "./mail.helper.js";
import { escapeHtml } from "./sanitize.helper.js";

/**
 * MFA bước 2: xác minh bằng mã OTP gửi về email (email-based 2FA).
 *
 * Tái dùng nguyên hạ tầng của luồng quên mật khẩu (model `ForgotPassword`,
 * `sendMail`, `generateOtp`) nhưng tách bằng `purpose: "login-2fa"`, nên:
 * - Mã dùng để đăng nhập không thể dùng để đổi mật khẩu (và ngược lại).
 * - OTP vẫn được băm bcrypt, có hạn 5 phút, có bộ đếm số lần nhập sai.
 *
 * Mật khẩu KHÔNG được kiểm tra ở đây. Bước 1 (kiểm mật khẩu) đã xong và đã trả
 * về danh tính; bước 2 chỉ chứng minh người đăng nhập thực sự kiểm soát được
 * hộp thư, nên kẻ có mật khẩu mà không có email vẫn không vào được.
 */

export const LOGIN_OTP_PURPOSE = "login-2fa";
export const LOGIN_OTP_TTL_MS = 5 * 60 * 1000; // 5 phút
export const LOGIN_OTP_MAX_ATTEMPTS = 5;
/* Khoảng cách tối thiểu giữa hai lần gửi mã cho cùng một email. Không có nó,
   mỗi lần bấm "Đăng nhập" là một email mới: người dùng gõ sai mật khẩu vài lần
   sẽ nhận một loạt mail, và Gmail có thể đánh dấu tài khoản gửi là spam.
   45 giây đủ cho người dùng thật (đọc mail mất hơn thế) nhưng chặn spam. */
export const LOGIN_OTP_RESEND_COOLDOWN_MS = 45 * 1000;

/**
 * Có bắt buộc bước xác minh email hay không.
 *
 * Mặc định BẬT: chỉ khi biến môi trường được đặt đúng chuỗi "false" mới tắt.
 * Viết theo hướng "mặc định an toàn" — thiếu biến, biến rỗng hay gõ sai đều dẫn
 * tới bật 2FA, chứ không âm thầm hạ cấp bảo mật.
 */
export const isMfaRequired = () => process.env.MFA_REQUIRED !== "false";

const maskEmail = (email) => {
  const [name = "", domain = ""] = `${email ?? ""}`.split("@");
  if (!name || !domain) return "";
  const visible = name.slice(0, 2);
  return `${visible}${"*".repeat(Math.max(1, name.length - visible.length))}@${domain}`;
};

const buildOtpMailHtml = (name, otp) => {
  /* `name` là họ tên / tên công ty do người dùng nhập. Nhúng thẳng vào HTML của
     email là chèn được thẻ vào hộp thư người nhận (email HTML injection), nên
     phải escape trước. `otp` do server sinh (toàn chữ số) nên an toàn. */
  const safeName = escapeHtml(name);
  return `
  <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a">
    <h2 style="margin:0 0 8px;font-size:20px">Mã xác minh đăng nhập ITJobs</h2>
    <p style="margin:0 0 16px;color:#475569">Xin chào <b>${safeName}</b>,</p>
    <p style="margin:0 0 12px">Có một lần đăng nhập vào tài khoản của bạn. Nhập mã sau để hoàn tất:</p>
    <p style="margin:0 0 16px;font-size:30px;font-weight:800;letter-spacing:8px;color:#0369a1">${otp}</p>
    <p style="margin:0 0 8px">Mã có hiệu lực trong <b>5 phút</b> và chỉ dùng được một lần.</p>
    <p style="margin:0;color:#64748b;font-size:13px">Nếu không phải bạn, hãy đổi mật khẩu ngay: mật khẩu của bạn có thể đã bị lộ.</p>
  </div>
`;
};

/**
 * Sinh mã mới và gửi về email. Mã cũ của cùng email (purpose login-2fa) bị xoá
 * trước, nên chỉ mã mới nhất còn hiệu lực — tránh trường hợp kẻ tấn công spam
 * nút "gửi lại" để giữ nhiều mã cùng sống.
 *
 * Trả về `true` nếu gửi được mail. Không trả OTP ra ngoài dưới bất kỳ dạng nào.
 */
export const createAndSendLoginOtp = async ({ email, displayName, force = false }) => {
  /* Chống spam mail: nếu vừa gửi mã cho email này trong vòng cooldown thì trả
     về "đã gửi" mà KHÔNG tạo mã mới và KHÔNG gửi thêm mail. `force = true` cho
     luồng "gửi lại" chủ động của người dùng (/resend-2fa). */
  if (!force) {
    const recent = await ForgotPassword.findOne({
      email,
      purpose: LOGIN_OTP_PURPOSE,
      createdAt: { $gt: new Date(Date.now() - LOGIN_OTP_RESEND_COOLDOWN_MS) },
    });

    if (recent) {
      return true;
    }
  }

  await ForgotPassword.deleteMany({ email, purpose: LOGIN_OTP_PURPOSE });

  const otp = generateOtp(8);
  const otpHash = await bcrypt.hash(otp, 10);

  await ForgotPassword.create({
    email,
    purpose: LOGIN_OTP_PURPOSE,
    otpHash,
    expiresAt: new Date(Date.now() + LOGIN_OTP_TTL_MS),
  });

  const sent = await sendMail(
    email,
    "Mã xác minh đăng nhập ITJobs",
    buildOtpMailHtml(displayName || email, otp)
  );

  // Không gửi được mail thì dọn luôn bản ghi, để lần sau không có mã "mồ côi".
  if (!sent) {
    await ForgotPassword.deleteMany({ email, purpose: LOGIN_OTP_PURPOSE });
    return false;
  }

  return true;
};

/**
 * Kiểm tra mã người dùng nhập.
 *
 * Kết quả:
 * - `{ ok: true }`             : mã đúng, đã đánh dấu dùng một lần.
 * - `{ ok: false, reason }`    : `missing` | `expired` | `too-many` | `wrong`.
 */
export const verifyLoginOtp = async ({ email, otp }) => {
  const record = await ForgotPassword.findOne({
    email,
    purpose: LOGIN_OTP_PURPOSE,
  });

  if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) {
    return { ok: false, reason: "missing" };
  }

  if (record.attempts >= LOGIN_OTP_MAX_ATTEMPTS) {
    await ForgotPassword.deleteOne({ _id: record._id });
    return { ok: false, reason: "too-many" };
  }

  const isMatch = await bcrypt.compare(`${otp ?? ""}`.trim(), record.otpHash);

  if (!isMatch) {
    record.attempts += 1;
    await record.save();
    return { ok: false, reason: "wrong" };
  }

  // Mã dùng một lần: đánh dấu rồi xoá hẳn để không thể phát lại.
  await ForgotPassword.deleteMany({ email, purpose: LOGIN_OTP_PURPOSE });
  return { ok: true };
};

export const getLoginOtpMessage = (reason) => {
  if (reason === "too-many") {
    return "Bạn đã nhập sai quá nhiều lần. Vui lòng đăng nhập lại để nhận mã mới!";
  }
  return "Mã xác minh không đúng hoặc đã hết hạn. Vui lòng nhập lại mã mới nhất!";
};

export const maskOtpEmail = maskEmail;
