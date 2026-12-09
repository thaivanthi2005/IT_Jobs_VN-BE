import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import ForgotPassword from "../model/forgot-password.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
import { sendMail, generateOtp } from "../helper/mail.helper.js";
import { escapeHtml } from "../helper/sanitize.helper.js";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const OTP_TTL_MS = 5 * 60 * 1000; // 5 phút
const OTP_MAX_ATTEMPTS = 5;
const RESET_COOKIE = "resetToken";
const RESET_TTL_MS = 10 * 60 * 1000; // 10 phút để nhập mật khẩu mới
/* Mã OTP của luồng quên mật khẩu được đánh dấu `purpose: "reset"` để không dùng
   lẫn với mã xác minh đăng nhập (`purpose: "login-2fa"`) trong cùng collection. */
const OTP_PURPOSE_RESET = "reset";

/** Chuẩn hoá email một chỗ duy nhất, tránh lệch hoa/thường giữa các bước. */
const normalizeEmail = (value) => `${value ?? ""}`.toLowerCase().trim();

/** Tìm tài khoản theo email ở cả hai bảng. `role` quyết định tab FE đang đứng. */
const findAccount = async ({ email, role }) => {
  const wanted = `${role ?? ""}`;

  if (wanted === "company") {
    const company = await AccountCompany.findOne({ email });
    return company ? { account: company, role: "company" } : null;
  }

  if (wanted === "user") {
    const user = await AccountUser.findOne({ email });
    return user ? { account: user, role: "user" } : null;
  }

  const user = await AccountUser.findOne({ email });
  if (user) return { account: user, role: "user" };

  const company = await AccountCompany.findOne({ email });
  if (company) return { account: company, role: "company" };

  return null;
};

/**
 * [POST] /auth/forgot-password
 *
 * Luôn trả về cùng một thông báo dù email có tồn tại hay không. Trả lỗi
 * "email không tồn tại" biến endpoint này thành công cụ dò danh sách khách hàng
 * — đúng lỗi mà loginPost đã tránh bằng `messageLoginFail`.
 */
export const forgotPasswordPost = async (req, res) => {
  const email = normalizeEmail(req.body.email);
  const role = req.body.role === "company" ? "company" : "user";

  // Thông báo chung: không tiết lộ email có trong hệ thống hay không.
  const publicMessage =
    "Nếu email này đã đăng ký, mã xác thực đã được gửi. Vui lòng kiểm tra hộp thư (cả mục Spam).";

  try {
    const found = await findAccount({ email, role });

    // Không có tài khoản: trả như thành công, không gửi mail.
    if (!found) {
      res.json({ code: "success", message: publicMessage });
      return;
    }

    // Vô hiệu hoá mọi mã cũ còn hiệu lực của email này: chỉ mã mới nhất dùng được.
    /* CHỈ xoá mã của luồng đặt lại mật khẩu (purpose: "reset"). Bản ghi
       `login-2fa` là mã đang chờ ở bước 2 của đăng nhập — xoá nó sẽ làm người
       dùng đang nhập OTP đăng nhập bị báo "mã không đúng/hết hạn" dù vừa nhận. */
    await ForgotPassword.deleteMany({ email, purpose: OTP_PURPOSE_RESET });

    const otp = generateOtp(8);
    const otpHash = await bcrypt.hash(otp, 10);

    await ForgotPassword.create({
      email,
      purpose: OTP_PURPOSE_RESET,
      otpHash,
      expiresAt: new Date(Date.now() + OTP_TTL_MS),
    });

    const name =
      found.role === "company"
        ? found.account.companyName || email
        : found.account.fullName || email;

    const html = `
      <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a">
        <h2 style="margin:0 0 8px;font-size:20px">Đặt lại mật khẩu ITJobs</h2>
        <p style="margin:0 0 16px;color:#475569">Xin chào <b>${escapeHtml(name)}</b>,</p>
        <p style="margin:0 0 12px">Mã xác thực của bạn là:</p>
        <p style="margin:0 0 16px;font-size:30px;font-weight:800;letter-spacing:8px;color:#0369a1">${otp}</p>
        <p style="margin:0 0 8px">Mã có hiệu lực trong <b>5 phút</b> và chỉ dùng được một lần.</p>
        <p style="margin:0;color:#64748b;font-size:13px">Nếu bạn không yêu cầu đổi mật khẩu, hãy bỏ qua email này. Mật khẩu hiện tại vẫn giữ nguyên.</p>
      </div>
    `;

    const sent = await sendMail(email, "Mã xác thực đặt lại mật khẩu ITJobs", html);

    // Gửi mail lỗi (SMTP chưa cấu hình, sai App Password): báo thật để người dùng
    // không ngồi chờ một email không bao giờ tới. Vẫn xoá OTP vừa tạo.
    if (!sent) {
      await ForgotPassword.deleteMany({ email, purpose: OTP_PURPOSE_RESET });
      res.json({
        code: "error",
        message: "Hệ thống chưa gửi được email. Vui lòng thử lại sau hoặc liên hệ hỗ trợ!",
      });
      return;
    }

    res.json({ code: "success", message: publicMessage, email, role: found.role });
  } catch (error) {
    console.error("[forgot-password]", error.message);
    res.json({ code: "error", message: "Không thể xử lý yêu cầu. Vui lòng thử lại sau!" });
  }
};


/**
 * [POST] /auth/verify-otp
 *
 * Đổi OTP lấy cookie `resetToken` ngắn hạn. Token này KHÔNG phải token đăng
 * nhập: nó mang thêm `purpose: "reset"` để các route được bảo vệ từ chối nó
 * nếu ai đó cố dùng như phiên làm việc bình thường.
 */
export const verifyOtpPost = async (req, res) => {
  const otp = `${req.body.otp ?? ""}`.trim();

  try {
    /* Luôn chuẩn hoá email về lowercase: bản ghi đăng ký được lưu bằng lowercase
       (registerPost hạ chữ), nên nếu người dùng gõ "A@Gmail.com" thì
       findOne({ email }) với chuỗi gốc sẽ KHÔNG tìm thấy tài khoản và báo
       "Tài khoản không tồn tại" dù email hoàn toàn đúng. */
    const email = normalizeEmail(req.body.email);

    const record = await ForgotPassword.findOne({
      email,
      purpose: OTP_PURPOSE_RESET,
    });

    if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) {
      res.json({
        code: "error",
        message: "Mã xác thực không đúng hoặc đã hết hạn. Vui lòng yêu cầu mã mới!",
      });
      return;
    }

    // Chặn dò OTP 8 số bằng cách thử liên tục.
    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      await ForgotPassword.deleteOne({ _id: record._id });
      res.json({
        code: "error",
        message: "Bạn đã nhập sai quá nhiều lần. Vui lòng yêu cầu mã mới!",
      });
      return;
    }

    const isMatch = await bcrypt.compare(otp, record.otpHash);

    if (!isMatch) {
      record.attempts += 1;
      await record.save();
      res.json({
        code: "error",
        message: "Mã xác thực không đúng hoặc đã hết hạn. Vui lòng yêu cầu mã mới!",
      });
      return;
    }

    const found = await findAccount({ email, role: req.body.role });
    if (!found) {
      // Tài khoản bị xoá giữa chừng: dọn luôn yêu cầu.
      await ForgotPassword.deleteMany({ email, purpose: OTP_PURPOSE_RESET });
      res.json({ code: "error", message: "Tài khoản không tồn tại!" });
      return;
    }

    // Đánh dấu đã dùng để mã không tái sử dụng được ở lần thứ hai.
    record.usedAt = new Date();
    await record.save();

    const resetToken = jwt.sign(
      { id: found.account.id, email, role: found.role, purpose: "reset" },
      `${process.env.JWT_SECRET}`,
      { algorithm: "HS256", expiresIn: "10m" }
    );

    // Cookie riêng, KHÔNG ghi đè cookie `token` của phiên đăng nhập.
    res.cookie(RESET_COOKIE, resetToken, getCookieOptions(RESET_TTL_MS, req));

    res.json({ code: "success", message: "Xác thực thành công!", email, role: found.role });
  } catch (error) {
    console.error("[verify-otp]", error.message);
    res.json({ code: "error", message: "Không thể xác thực. Vui lòng thử lại sau!" });
  }
};


/**
 * [POST] /auth/reset-password
 *
 * Chỉ đổi mật khẩu khi có `resetToken` hợp lệ, đúng purpose, còn hạn và đúng
 * role. Chưa qua bước OTP thì không có cookie này nên không thể gọi tắt.
 */
export const resetPasswordPost = async (req, res) => {
  const password = `${req.body.password ?? ""}`;
  const token = req.cookies?.[RESET_COOKIE];

  if (!token) {
    res.json({
      code: "error",
      message: "Phiên đổi mật khẩu đã hết hạn. Vui lòng yêu cầu mã mới!",
    });
    return;
  }

  try {
    const decoded = jwt.verify(token, `${process.env.JWT_SECRET}`, {
      algorithms: ["HS256"],
    });

    // Token đăng nhập thường KHÔNG được dùng ở đây, và ngược lại.
    if (decoded.purpose !== "reset" || !isValidId(decoded.id)) {
      res.json({ code: "error", message: "Phiên đổi mật khẩu không hợp lệ!" });
      return;
    }

    const hashedPass = await bcrypt.hash(password, 10);
    const Model = decoded.role === "company" ? AccountCompany : AccountUser;

    /* Đặt mật khẩu mới đồng thời tăng `tokenVersion`: mọi JWT phát trước thời
       điểm này (kể cả token kẻ tấn công đã đánh cắp) bị middleware từ chối ngay
       ở request kế tiếp, thay vì còn sống tới hết hạn 1 ngày.
       `$inc` để không ghi đè giá trị đang tăng song song ở request khác. */
    const result = await Model.updateOne(
      { _id: decoded.id },
      { password: hashedPass, $inc: { tokenVersion: 1 }, lockUntil: null, loginAttempts: 0 }
    );

    if (result.matchedCount === 0) {
      res.json({ code: "error", message: "Tài khoản không tồn tại!" });
      return;
    }

    // Dọn sạch: chỉ xoá mã của luồng đổi mật khẩu, không đụng mã đăng nhập 2FA.
    await ForgotPassword.deleteMany({
      email: `${decoded.email}`.toLowerCase().trim(),
      purpose: OTP_PURPOSE_RESET,
    });
    res.clearCookie(RESET_COOKIE, getCookieOptions(undefined, req));

    // Đổi mật khẩu xong phải đăng nhập lại: xoá luôn cookie phiên nếu có.
    res.clearCookie("token", getCookieOptions(undefined, req));

    res.json({ code: "success", message: "Đổi mật khẩu thành công! Vui lòng đăng nhập lại." });
  } catch (error) {
    console.error("[reset-password]", error.message);
    res.clearCookie(RESET_COOKIE, getCookieOptions(undefined, req));
    res.json({
      code: "error",
      message: "Phiên đổi mật khẩu đã hết hạn. Vui lòng yêu cầu mã mới!",
    });
  }
};

