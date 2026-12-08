import mongoose from "mongoose";

const schema = new mongoose.Schema(
  {
    fullName: String,
    email: String,
    password: String,
    avatar: String,
    phone: String,
    /* Chống brute-force bằng cách khoá theo TÀI KHOẢN, không chỉ theo IP:
       rate limit theo IP bị vô hiệu khi kẻ tấn công đổi IP (botnet, proxy).
       `loginAttempts` đếm số lần sai liên tiếp, chạm ngưỡng thì ghi `lockUntil`. */
    loginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    /* Số hiệu phiên. Nằm trong payload JWT và được so với DB ở mỗi request:
       đổi mật khẩu => tăng số này => toàn bộ token cũ bị từ chối ngay, không
       phải chờ hết hạn 1 ngày. */
    tokenVersion: { type: Number, default: 0 },
  },
  {
    timestamps: true,
  }
);

const AccountUser = mongoose.model("AccountUser", schema, "accounts-user");

export default AccountUser;
