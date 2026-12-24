import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    companyName: String,
    /* Unique index trên email: chặn hai tài khoản công ty trùng email khi hai
       request đăng ký gửi song song (controller chỉ kiểm tra trước khi tạo). */
    email: { type: String, unique: true, index: true },
    password: String,
    city: String,
    address: String,
    companyModel: String,
    companyEmployees: String,
    workingTime: String,
    workOvertime: String,
    description: String,
    logo: String,
    phone: String,
    /* Giống tài khoản ứng viên: khoá theo tài khoản khi nhập sai nhiều lần
       và tăng `tokenVersion` để thu hồi toàn bộ token cũ sau khi đổi mật khẩu. */
    loginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    /* Khoá tài khoản bởi quản trị viên (tài liệu cũ coi như đang hoạt động). */
    isActive: { type: Boolean, default: true },
    lockedAt: { type: Date, default: null },
    lockedReason: { type: String, default: "" },
    lockedBy: { type: String, default: "" },
    tokenVersion: { type: Number, default: 0 },
  },
  {
    timestamps: true,
  }
);

const AccountCompany = mongoose.model(
  "AccountCompany",
  schema,
  "accounts-company"
);

export default AccountCompany;
