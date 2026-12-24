import jwt from "jsonwebtoken";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import AccountAdmin from "../model/account-admin.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
import { isTokenVersionValid } from "../helper/session.helper.js";
import { getAdminPermissions, getAdminRoleLabel } from "../config/admin.js";
import { PENDING_COOKIE } from "../middleware/twoFactor.middleware.js";
import {
  sanitizePlainText,
  sanitizeRichText,
} from "../helper/sanitize.helper.js";
import mongoose from "mongoose";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

export const check = async (req, res) => {
  try {
    const token = req.cookies.token;

    if (!token) {
      res.json({
        code: "error",
        message: "Token không hợp lệ !",
      });
      return;
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });
    const { id, email, purpose, role } = decoded;

    // Token của luồng khác (reset mật khẩu / chờ 2FA) không phải phiên đăng nhập
    if (purpose) {
      res.clearCookie("token", getCookieOptions(undefined, req));
      res.json({
        code: "error",
        message: "Token không hợp lệ !",
      });
      return;
    }

    // Chặn id không phải ObjectId hợp lệ (token bị sửa) để tránh CastError
    if (!isValidId(id)) {
      res.clearCookie("token", getCookieOptions(undefined, req));
      res.json({
        code: "error",
        message: "Tài khoản không tồn tại !",
      });
      return;
    }

    // ADMIN — tài khoản quản trị nằm ở collection riêng, token role="admin"
    if (role === "admin") {
      const existAccountAdmin = await AccountAdmin.findOne({ _id: id, email });
      if (
        !existAccountAdmin ||
        existAccountAdmin.isActive === false ||
        !isTokenVersionValid(decoded, existAccountAdmin)
      ) {
        res.clearCookie("token", getCookieOptions(undefined, req));
        res.json({
          code: "error",
          message: "Phiên đăng nhập không hợp lệ hoặc đã hết hiệu lực. Vui lòng đăng nhập lại!",
        });
        return;
      }
      res.json({
        code: "success",
        message: "TOKEN HỢP LỆ",
        infoAdmin: {
          id: existAccountAdmin.id,
          fullName: sanitizePlainText(existAccountAdmin.fullName, 100) || "Quản trị viên",
          email: existAccountAdmin.email,
          role: existAccountAdmin.role,
          roleLabel: getAdminRoleLabel(existAccountAdmin.role),
          permissions: getAdminPermissions(existAccountAdmin.role),
        },
      });
      return;
    }

    // USER
    const existAccountUser = await AccountUser.findOne({
      _id: id,
      email: email,
    });

    if (existAccountUser) {
      if (existAccountUser.isActive === false) {
        res.clearCookie("token", getCookieOptions(undefined, req));
        res.json({ code: "error", message: "Tài khoản đã bị khoá. Vui lòng liên hệ bộ phận hỗ trợ!" });
        return;
      }
      // Phiên đã bị thu hồi do đổi mật khẩu => coi như chưa đăng nhập
      if (!isTokenVersionValid(decoded, existAccountUser)) {
        res.clearCookie("token", getCookieOptions(undefined, req));
        res.json({
          code: "error",
          message: "Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại !",
        });
        return;
      }

      const infoUser = {
        id: existAccountUser.id,
        fullName: sanitizePlainText(existAccountUser.fullName, 100),
        email: existAccountUser.email,
        avatar: existAccountUser.avatar,
        phone: sanitizePlainText(existAccountUser.phone, 30),
      };
      res.json({
        code: "success",
        message: "TOKEN HỢP LỆ",
        infoUser: infoUser,
      });
      return;
    }

    // COMPANY
    const existAccountCompany = await AccountCompany.findOne({
      _id: id,
      email: email,
    });

    if (existAccountCompany) {
      if (existAccountCompany.isActive === false) {
        res.clearCookie("token", getCookieOptions(undefined, req));
        res.json({ code: "error", message: "Tài khoản đã bị khoá. Vui lòng liên hệ bộ phận hỗ trợ!" });
        return;
      }
      // Phiên đã bị thu hồi do đổi mật khẩu
      if (!isTokenVersionValid(decoded, existAccountCompany)) {
        res.clearCookie("token", getCookieOptions(undefined, req));
        res.json({
          code: "error",
          message: "Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại !",
        });
        return;
      }

      const infoCompany = {
        id: existAccountCompany.id,
        companyName: sanitizePlainText(existAccountCompany.companyName, 200),
        email: existAccountCompany.email,
        city: existAccountCompany.city,
        address: sanitizePlainText(existAccountCompany.address, 500),
        companyModel: sanitizePlainText(existAccountCompany.companyModel, 100),
        companyEmployees: sanitizePlainText(
          existAccountCompany.companyEmployees,
          100
        ),
        workingTime: sanitizePlainText(existAccountCompany.workingTime, 100),
        workOvertime: sanitizePlainText(existAccountCompany.workOvertime, 100),
        description: sanitizeRichText(existAccountCompany.description),
        logo: existAccountCompany.logo,
        phone: sanitizePlainText(existAccountCompany.phone, 30),
      };
      res.json({
        code: "success",
        message: "TOKEN HỢP LỆ",
        infoCompany: infoCompany,
      });
      return;
    }

    if (!existAccountUser && !existAccountCompany) {
      res.clearCookie("token", getCookieOptions(undefined, req));
      res.json({
        code: "error",
        message: "Tài khoản không tồn tại !",
      });
      return;
    }
  } catch (error) {
    res.json({
      code: "error",
      message: "Có lỗi xảy ra !",
    });
  }
};

export const logout = async (req, res) => {
  // Xoá cả cookie tạm của bước 2FA, tránh sót phiên dở dang sau khi đăng xuất
  res.clearCookie(PENDING_COOKIE, getCookieOptions(undefined, req));
  res.clearCookie("resetToken", getCookieOptions(undefined, req));
  res.clearCookie("token", getCookieOptions(undefined, req));
  res.json({
    code: "success",
    message: "ĐĂNG XUẤT THÀNH CÔNG",
  });
};
