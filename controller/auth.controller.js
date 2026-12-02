import jwt from "jsonwebtoken";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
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
    const { id, email } = decoded;

    // Chặn id không phải ObjectId hợp lệ (token bị sửa) để tránh CastError
    if (!isValidId(id)) {
      res.clearCookie("token", getCookieOptions(undefined, req));
      res.json({
        code: "error",
        message: "Tài khoản không tồn tại !",
      });
      return;
    }

    // USER
    const existAccountUser = await AccountUser.findOne({
      _id: id,
      email: email,
    });

    if (existAccountUser) {
      const infoUser = {
        id: existAccountUser.id,
        fullName: existAccountUser.fullName,
        email: existAccountUser.email,
        avatar: existAccountUser.avatar,
        phone: existAccountUser.phone,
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
      const infoCompany = {
        id: existAccountCompany.id,
        companyName: existAccountCompany.companyName,
        email: existAccountCompany.email,
        city: existAccountCompany.city,
        address: existAccountCompany.address,
        companyModel: existAccountCompany.companyModel,
        companyEmployees: existAccountCompany.companyEmployees,
        workingTime: existAccountCompany.workingTime,
        workOvertime: existAccountCompany.workOvertime,
        description: existAccountCompany.description,
        logo: existAccountCompany.logo,
        phone: existAccountCompany.phone,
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
  res.clearCookie("token", getCookieOptions(undefined, req));
  res.json({
    code: "success",
    message: "ĐĂNG XUẤT THÀNH CÔNG",
  });
};
