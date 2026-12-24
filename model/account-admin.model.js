import mongoose from "mongoose";
import { ADMIN_ROLES } from "../config/admin.js";

/**
 * Tài khoản quản trị trị hệ thống (tách riêng khỏi ứng viên / nhà tuyển dụng).
 * Đăng nhập bằng email + mật khẩu, khoá theo tài khoản khi sai nhiều lần và
 * dùng `tokenVersion` để thu hồi phiên ngay lập tức.
 */
const schema = new mongoose.Schema(
  {
    fullName: { type: String, default: "Quản trị viên" },
    email: { type: String, unique: true, index: true, required: true },
    password: { type: String, required: true },
    role: { type: String, enum: ADMIN_ROLES, default: "moderator" },
    isActive: { type: Boolean, default: true },
    loginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    tokenVersion: { type: Number, default: 0 },
    lastLoginAt: { type: Date, default: null },
    createdBy: { type: String, default: "" },
  },
  { timestamps: true }
);

const AccountAdmin = mongoose.model("AccountAdmin", schema, "accounts-admin");

export default AccountAdmin;
