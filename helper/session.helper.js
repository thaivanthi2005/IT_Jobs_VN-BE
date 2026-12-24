import jwt from "jsonwebtoken";
import { getCookieOptions } from "./cookie.helper.js";

/**
 * Quản lý phiên đăng nhập ở một chỗ duy nhất.
 *
 * Token mang thêm `tv` (tokenVersion). Mỗi request, middleware xác thực so `tv`
 * trong token với `tokenVersion` trong DB: đổi mật khẩu => tăng `tokenVersion`
 * => mọi token phát trước đó bị từ chối NGAY, không phải chờ hết hạn 1 ngày.
 * Đây là cơ chế thu hồi phiên mà JWT thuần không có.
 */

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 1 ngày

/** Ký token phiên cho tài khoản. `role` quyết định middleware nào chấp nhận. */
export const signSessionToken = (account, role) => {
  const payload = {
    id: account.id ?? account._id,
    email: account.email,
    role,
    tv: Number(account.tokenVersion ?? 0),
  };
  // Với quản trị, giữ thêm role nghiệp vụ (super_admin/admin/moderator/accountant)
  // để FE hiển thị đúng nhãn; middleware vẫn đọc role mới nhất từ DB mỗi request.
  if (role === "admin") {
    payload.adminRole = account.adminRole ?? account.role;
  }

  return jwt.sign(payload, `${process.env.JWT_SECRET}`, {
    algorithm: "HS256",
    expiresIn: "1d",
  });
};

/**
 * Phát phiên: ký token rồi gắn cookie httpOnly.
 * Dùng chung cho login (sau khi qua 2FA) và cho các luồng đăng nhập khác.
 */
export const issueSession = (account, role, req, res) => {
  const token = signSessionToken(account, role);
  res.cookie("token", token, getCookieOptions(SESSION_TTL_MS, req));
  return token;
};

/**
 * So `tv` trong token với `tokenVersion` hiện tại của tài khoản.
 *
 * Token phát trước khi bật tính năng này không có `tv` => coi như 0. Nhờ vậy
 * các phiên đang mở không bị đăng xuất hàng loạt khi deploy, mà vẫn bị thu hồi
 * đúng lúc khi `tokenVersion` tăng lên.
 */
export const isTokenVersionValid = (decoded, account) =>
  Number(decoded?.tv ?? 0) === Number(account?.tokenVersion ?? 0);
