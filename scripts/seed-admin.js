/**
 * Tạo / cập nhật tài khoản quản trị đầu tiên.
 *
 * Cách dùng (khuyến nghị truyền qua biến môi trường, KHÔNG lưu mật khẩu vào git):
 *   ADMIN_EMAIL=admin@itjobs.vn ADMIN_PASSWORD='MatKhauManh123!' npm run seed:admin
 *
 * Hoặc tham số dòng lệnh:
 *   node scripts/seed-admin.js --email admin@itjobs.vn --password '...' --name 'Admin' --role super_admin
 *
 * Biến môi trường hỗ trợ: ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_NAME, ADMIN_ROLE.
 * Nếu tài khoản đã tồn tại, script cập nhật mật khẩu / role / tên và mở khoá
 * (đồng thời tăng tokenVersion để thu hồi mọi phiên cũ).
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import AccountAdmin from "../model/account-admin.model.js";
import { ADMIN_ROLES } from "../config/admin.js";

dotenv.config();

const readArg = (name) => {
  const prefix = `--${name}=`;
  const withEq = process.argv.find((arg) => arg.startsWith(prefix));
  if (withEq) return withEq.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    return process.argv[index + 1];
  }
  return undefined;
};

const email = `${readArg("email") ?? process.env.ADMIN_EMAIL ?? ""}`.toLowerCase().trim();
const password = `${readArg("password") ?? process.env.ADMIN_PASSWORD ?? ""}`;
const fullName = `${readArg("name") ?? process.env.ADMIN_NAME ?? "Quản trị viên"}`.trim();
const role = `${readArg("role") ?? process.env.ADMIN_ROLE ?? "super_admin"}`.trim();

const fail = (message) => {
  console.error(`[seed-admin] ${message}`);
  process.exit(1);
};

if (!process.env.DATABASE) fail("Thiếu biến môi trường DATABASE trong file .env");
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail("Email quản trị không hợp lệ (truyền ADMIN_EMAIL hoặc --email)");
}
if (password.length < 8) {
  fail("Mật khẩu quản trị phải có ít nhất 8 ký tự (truyền ADMIN_PASSWORD hoặc --password)");
}
if (!ADMIN_ROLES.includes(role)) {
  fail(`Role không hợp lệ. Chọn một trong: ${ADMIN_ROLES.join(", ")}`);
}

const run = async () => {
  await mongoose.connect(process.env.DATABASE);
  try {
    const hashed = await bcrypt.hash(password, 10);
    const existing = await AccountAdmin.findOne({ email });

    if (existing) {
      existing.fullName = fullName || existing.fullName;
      existing.password = hashed;
      existing.role = role;
      existing.isActive = true;
      existing.lockedAt = null;
      existing.lockedReason = "";
      existing.lockedBy = "";
      existing.loginAttempts = 0;
      existing.lockUntil = null;
      existing.tokenVersion = Number(existing.tokenVersion || 0) + 1;
      await existing.save();
      console.log(`[seed-admin] Đã cập nhật tài khoản quản trị ${email} (role=${role}).`);
    } else {
      await AccountAdmin.create({
        fullName: fullName || "Quản trị viên",
        email,
        password: hashed,
        role,
        isActive: true,
        createdBy: "seed-admin",
      });
      console.log(`[seed-admin] Đã tạo tài khoản quản trị ${email} (role=${role}).`);
    }
    console.log("[seed-admin] Hoàn tất. Hãy đăng nhập tại /admin/login và đổi mật khẩu định kỳ.");
  } finally {
    await mongoose.disconnect();
  }
};

run().catch((error) => {
  console.error("[seed-admin] Lỗi:", error.message);
  process.exit(1);
});
