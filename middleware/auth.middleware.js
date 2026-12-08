import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
import { isTokenVersionValid } from "../helper/session.helper.js";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const MODELS = { user: AccountUser, company: AccountCompany };

const rejectToken = (req, res, message) => {
  res.clearCookie("token", getCookieOptions(undefined, req));
  res.json({ code: "error", message });
};

/**
 * Xác thực phiên đăng nhập dùng chung cho cả hai loại tài khoản.
 *
 * Ba lớp kiểm tra, đều phải qua:
 * 1. `jwt.verify` với thuật toán cố định HS256 => chặn token bị sửa / "alg: none".
 * 2. `purpose` phải rỗng => token đổi mật khẩu (`reset`) và token chờ 2FA
 *    (`2fa-pending`) KHÔNG được dùng như phiên làm việc bình thường.
 * 3. `decoded.tv === account.tokenVersion` => thu hồi token. Đổi mật khẩu làm
 *    `tokenVersion` tăng, nên mọi token phát trước đó mất hiệu lực ngay.
 */
const verifyToken = (role) => async (req, res, next) => {
  const token = req.cookies.token;
  if (!token) {
    res.json({
      code: "error",
      message: "Vui lòng gửi kèm TOKEN !",
    });
    return;
  }

  try {
    // Chỉ chấp nhận thuật toán HS256, tránh tấn công "alg: none"
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });
    const { id, email, purpose } = decoded;

    // Token của luồng khác (đổi mật khẩu / chờ 2FA) không phải phiên đăng nhập
    if (purpose) {
      rejectToken(req, res, "TOKEN Không hợp lệ !");
      return;
    }

    if (!isValidId(id)) {
      rejectToken(req, res, "TOKEN Không hợp lệ !");
      return;
    }

    const account = await MODELS[role].findOne({ _id: id, email: email });

    if (!account) {
      rejectToken(req, res, "TOKEN Không hợp lệ !");
      return;
    }

    // Phiên đã bị thu hồi (đổi mật khẩu) => buộc đăng nhập lại
    if (!isTokenVersionValid(decoded, account)) {
      rejectToken(
        req,
        res,
        "Phiên đăng nhập đã hết hiệu lực do mật khẩu thay đổi. Vui lòng đăng nhập lại!"
      );
      return;
    }

    req.account = account;
    next();
  } catch (error) {
    rejectToken(req, res, "TOKEN Không hợp lệ !");
  }
};

export const verifyTokenUser = verifyToken("user");

export const verifyTokenCompany = verifyToken("company");
