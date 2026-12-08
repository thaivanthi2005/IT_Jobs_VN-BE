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
 * Xác thực cookie tạm và nạp tài khoản vào `req.account` cho bước 2.
 * `role` do route quy định, không đọc từ token, nên token của ứng viên không
 * dùng được ở route của nhà tuyển dụng.
 */
export const verifyPendingTwoFactor = (role) => async (req, res, next) => {
  const token = req.cookies?.[PENDING_COOKIE];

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
