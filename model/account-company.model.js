import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    companyName: String,
    email: String,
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
