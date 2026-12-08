import Joi from "joi";

/**
 * Dùng chung cho bước 2 của đăng nhập ở cả hai loại tài khoản
 * (`/user/verify-2fa`, `/company/verify-2fa`).
 *
 * Ràng buộc đúng 8 chữ số giống mã phát ra ở `helper/mail.helper.js`, để dữ liệu
 * rác không chạm tới bcrypt và không tốn một lượt trong bộ đếm `attempts`.
 */
const otpSchema = Joi.string()
  .required()
  .pattern(/^\d{8}$/)
  .messages({
    "string.empty": "Vui lòng nhập mã xác minh!",
    "string.pattern.base": "Mã xác minh phải gồm 8 chữ số!",
  });

export const verifyTwoFactorPost = (req, res, next) => {
  const schema = Joi.object({
    otp: otpSchema,
  });

  const { error } = schema.validate(req.body);

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  next();
};
