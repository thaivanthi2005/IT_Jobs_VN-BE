import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import AccountAdmin from "../model/account-admin.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
import { isTokenVersionValid } from "../helper/session.helper.js";
import { hasAdminPermission } from "../config/admin.js";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const MODELS = { user: AccountUser, company: AccountCompany, admin: AccountAdmin };

const rejectToken = (req, res, message, statusCode) => {
  res.clearCookie("token", getCookieOptions(undefined, req));
  if (statusCode) {
    res.status(statusCode).json({ code: "error", message });
    return;
  }
  res.json({ code: "error", message });
};

/**
 * Xác thực phiên đăng nhập dùng chung cho ứng viên / nhà tuyển dụng / quản trị.
 *
 * Bốn lớp kiểm tra, đều phải qua:
 * 1. `jwt.verify` với thuật toán cố định HS256 => chặn token bị sửa / "alg: none".
 * 2. `purpose` phải rỗng => token đổi mật khẩu (`reset`) và token chờ 2FA
 *    (`2fa-pending`) KHÔNG được dùng như phiên làm việc bình thường.
 * 3. `role` trong token phải khớp middleware => token công ty không gọi được API
 *    ứng viên/quản trị và ngược lại.
 * 4. `decoded.tv === account.tokenVersion` và tài khoản không bị khoá.
 */
const verifyToken = (role, { httpStatus } = {}) => async (req, res, next) => {
  const token = req.cookies.token;
  if (!token) {
    rejectToken(
      req,
      res,
      httpStatus ? "Vui lòng đăng nhập để tiếp tục!" : "Vui lòng gửi kèm TOKEN !",
      httpStatus ? 401 : undefined
    );
    return;
  }

  try {
    // Chỉ chấp nhận thuật toán HS256, tránh tấn công "alg: none"
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });
    const { id, email, purpose, role: tokenRole } = decoded;

    // Token của luồng khác (đổi mật khẩu / chờ 2FA) không phải phiên đăng nhập
    if (purpose) {
      rejectToken(
        req,
        res,
        "TOKEN Không hợp lệ !",
        httpStatus ? 401 : undefined
      );
      return;
    }

    // Token phải được phát đúng cho loại tài khoản đang gọi API
    if (tokenRole !== role) {
      rejectToken(
        req,
        res,
        "TOKEN Không hợp lệ !",
        httpStatus ? 401 : undefined
      );
      return;
    }

    if (!isValidId(id)) {
      rejectToken(
        req,
        res,
        "TOKEN Không hợp lệ !",
        httpStatus ? 401 : undefined
      );
      return;
    }

    const account = await MODELS[role].findOne({ _id: id, email: email });

    if (!account) {
      rejectToken(
        req,
        res,
        "TOKEN Không hợp lệ !",
        httpStatus ? 401 : undefined
      );
      return;
    }

    // Tài khoản bị quản trị viên khoá => thu hồi phiên ngay
    if (account.isActive === false) {
      rejectToken(
        req,
        res,
        "Tài khoản đã bị khoá. Vui lòng liên hệ bộ phận hỗ trợ!",
        httpStatus ? 403 : undefined
      );
      return;
    }

    // Phiên đã bị thu hồi (đổi mật khẩu / khoá tài khoản) => buộc đăng nhập lại
    if (!isTokenVersionValid(decoded, account)) {
      rejectToken(
        req,
        res,
        "Phiên đăng nhập đã hết hiệu lực do mật khẩu thay đổi. Vui lòng đăng nhập lại!",
        httpStatus ? 401 : undefined
      );
      return;
    }

    req.account = account;
    next();
  } catch (error) {
    rejectToken(
      req,
      res,
      "TOKEN Không hợp lệ !",
      httpStatus ? 401 : undefined
    );
  }
};

export const verifyTokenUser = verifyToken("user");

export const verifyTokenCompany = verifyToken("company");

export const verifyTokenAdmin = verifyToken("admin", { httpStatus: true });

/** Chặn thao tác nếu role quản trị không có quyền tương ứng. */
export const requirePermission = (permission) => (req, res, next) => {
  if (!hasAdminPermission(req.account?.role, permission)) {
    res.status(403).json({
      code: "error",
      message: "Bạn không có quyền thực hiện thao tác này!",
    });
    return;
  }
  next();
};
