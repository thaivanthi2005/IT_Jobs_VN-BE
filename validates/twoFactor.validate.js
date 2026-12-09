import Joi from "joi";

/**
 * Dùng chung cho bước 2 của đăng nhập ở cả hai loại tài khoản
 * (`/user/verify-2fa`, `/company/verify-2fa`).
 *
 * Ràng buộc đúng 8 chữ số giống mã phát ra ở `helper/mail.helper.js`, để dữ liệu
 * rác không chạm tới bcrypt và không tốn một lượt trong bộ đếm `attempts`.
 *
 * `.trim()` đặt TRƯỚC `.pattern()`: người dùng copy mã từ email thường dính
 * khoảng trắng/xuống dòng ở hai đầu. Trước đây `pattern` chạy trên chuỗi chưa
 * trim nên mã ĐÚNG vẫn bị từ chối với lỗi "phải gồm 8 chữ số".
 */
const otpSchema = Joi.string()
  .trim()
  .required()
  .pattern(/^\d{8}$/)
  .messages({
    "string.empty": "Vui lòng nhập mã xác minh!",
    "string.pattern.base": "Mã xác minh phải gồm 8 chữ số!",
  });

export const verifyTwoFactorPost = (req, res, next) => {
  const schema = Joi.object({
    otp: otpSchema,
    /* Token chờ 2FA do bước 1 trả về trong body. Phải khai báo ở đây, nếu không
       Joi (mặc định `allowUnknown: false`) từ chối cả request với lỗi
       `"pendingToken" is not allowed` — đúng lỗi làm bước 2 không chạy được khi
       FE và API khác site (cookie bị chặn nên FE phải gửi token trong body). */
    pendingToken: Joi.string().optional().allow(""),
  });

  const { error, value } = schema.validate(req.body);

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  /* Gán lại giá trị ĐÃ trim: Joi chỉ trả về bản đã chuẩn hoá, không sửa
     `req.body`. Không gán lại thì controller vẫn đọc chuỗi còn khoảng trắng. */
  req.body.otp = value.otp;

  next();
};
