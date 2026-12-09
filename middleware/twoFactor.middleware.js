import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";

/**
 * Cookie tạm giữa bước 1 (đúng mật khẩu) và bước 2 (đúng mã OTP).
 *
 * Đây KHÔNG phải phiên đăng nhập: mang `purpose: "2fa-pending"`, hạn 10 phút, và
 * mọi middleware bảo vệ khác đều từ chối vì không phải `purpose` hợp lệ. Nhờ vậy
 * nếu kẻ tấn công copy cookie này vào `token` cũng không qua được cửa nào.
 */
export const PENDING_COOKIE = "pending2fa";
export const PENDING_TTL_MS = 10 * 60 * 1000; // 10 phút
export const PENDING_PURPOSE = "2fa-pending";

export const signPendingToken = (account, role) =>
  jwt.sign(
    {
      id: account.id ?? account._id,
      email: account.email,
      role,
      purpose: PENDING_PURPOSE,
    },
    `${process.env.JWT_SECRET}`,
    { algorithm: "HS256", expiresIn: "10m" }
  );

export const setPendingCookie = (account, role, req, res) => {
  const token = signPendingToken(account, role);
  res.cookie(PENDING_COOKIE, token, getCookieOptions(PENDING_TTL_MS, req));
  return token;
};

export const clearPendingCookie = (req, res) => {
  res.clearCookie(PENDING_COOKIE, getCookieOptions(undefined, req));
};

const MODELS = { user: AccountUser, company: AccountCompany };

/**
 * Lấy token chờ 2FA từ request, theo thứ tự ưu tiên:
 *  1. `pendingToken` trong body  — FE gửi lại token nhận được ở bước 1.
 *  2. Cookie `pending2fa`        — đường dự phòng cho client cũ / cùng site.
 *  3. Header `Authorization: Bearer` — cho app mobile hoặc client không dùng cookie.
 *
 * Vì sao cần (1): cookie đặt bởi `api.devjobs.click` là cookie của host API. Khi
 * FE chạy ở `localhost:3000` hoặc một site khác, request `fetch` sang API là
 * cross-site nên trình duyệt coi `pending2fa` (SameSite=Lax) là third-party
 * cookie và KHÔNG gửi lại ở bước 2 — server báo "Phiên xác minh đã hết hạn" dù
 * người dùng vừa nhập đúng mật khẩu và nhận được mã. Token trong body không bị
 * ràng buộc đó nên luồng chạy được ở mọi cấu hình tên miền.
 *
 * Token này KHÔNG phải phiên đăng nhập: vẫn mang `purpose: "2fa-pending"`, hạn
 * 10 phút, và chỉ đủ để gọi /verify-2fa + /resend-2fa — vẫn phải có mã OTP.
 */
const readPendingToken = (req) => {
  const fromBody = req.body?.pendingToken;
  if (typeof fromBody === "string" && fromBody.trim()) return fromBody.trim();

  const fromCookie = req.cookies?.[PENDING_COOKIE];
  if (typeof fromCookie === "string" && fromCookie) return fromCookie;

  const auth = req.headers?.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }

  return "";
};

/**
 * Xác thực cookie tạm và nạp tài khoản vào `req.account` cho bước 2.
 * `role` do route quy định, không đọc từ token, nên token của ứng viên không
 * dùng được ở route của nhà tuyển dụng.
 */
export const verifyPendingTwoFactor = (role) => async (req, res, next) => {
  const token = readPendingToken(req);

  if (!token) {
    res.json({
      code: "error",
      message: "Phiên xác minh đã hết hạn. Vui lòng đăng nhập lại!",
    });
    return;
  }

  try {
    const decoded = jwt.verify(token, `${process.env.JWT_SECRET}`, {
      algorithms: ["HS256"],
    });

    if (
      decoded.purpose !== PENDING_PURPOSE ||
      decoded.role !== role ||
      !mongoose.Types.ObjectId.isValid(`${decoded.id}`)
    ) {
      clearPendingCookie(req, res);
      res.json({
        code: "error",
        message: "Phiên xác minh không hợp lệ. Vui lòng đăng nhập lại!",
      });
      return;
    }

    const account = await MODELS[role].findOne({
      _id: decoded.id,
      email: decoded.email,
    });

    if (!account) {
      clearPendingCookie(req, res);
      res.json({
        code: "error",
        message: "Tài khoản không tồn tại!",
      });
      return;
    }

    req.account = account;
    next();
  } catch (error) {
    clearPendingCookie(req, res);
    res.json({
      code: "error",
      message: "Phiên xác minh đã hết hạn. Vui lòng đăng nhập lại!",
    });
  }
};
