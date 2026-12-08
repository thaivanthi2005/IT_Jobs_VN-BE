import crypto from "crypto";
import nodemailer from "nodemailer";

/**
 * Gửi mail qua SMTP.
 *
 * Thông tin đăng nhập chỉ đọc từ biến môi trường `EMAIL_USER` / `EMAIL_PASS`
 * (với Gmail là địa chỉ đầy đủ và App Password 16 ký tự, KHÔNG phải mật khẩu
 * đăng nhập Gmail). Không có giá trị mặc định nào ở đây: secret trong code là
 * secret đã lộ.
 *
 * Toàn bộ hàm trả về `false` thay vì throw khi thiếu cấu hình, để route gọi nó
 * vẫn phản hồi được cho người dùng thay vì treo 500.
 */

let transporter = null;

const getTransporter = () => {
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_PASS;

  if (!user || !pass) {
    console.error(
      "[mail] Thiếu EMAIL_USER hoặc EMAIL_PASS trong biến môi trường. Không gửi được mail."
    );
    return null;
  }

  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: "gmail",
      auth: { user, pass },
    });
  }

  return transporter;
};

export const sendMail = async (to, subject, html) => {
  const client = getTransporter();
  if (!client) return false;

  try {
    await client.sendMail({
      from: `"ITJobs" <${process.env.EMAIL_USER}>`,
      to,
      subject,
      html,
    });
    return true;
  } catch (error) {
    // Chỉ log message: object lỗi của SMTP có thể chứa nội dung mail.
    console.error("[mail] Gửi mail thất bại:", error.message);
    return false;
  }
};

/** Mã OTP gồm toàn chữ số, sinh bằng crypto để không đoán được thứ tự. */
export const generateOtp = (length = 8) => {
  let code = "";
  for (let i = 0; i < length; i += 1) {
    code += crypto.randomInt(0, 10).toString();
  }
  return code;
};
