import Joi from "joi";

const emailSchema = Joi.string()
  .required()
  .email()
  .messages({
    "string.empty": "Vui lòng nhập email của bạn!",
    "string.email": "Email không đúng định dạng!",
  });

const roleSchema = Joi.string().valid("user", "company").optional();

/* Token Cloudflare Turnstile do FE gửi lên (giống `/user/register`).
   Phải khai báo ở đây, nếu không Joi sẽ từ chối body vì key lạ
   (`allowUnknown` mặc định là false). */
const turnstileSchema = Joi.string().optional().allow("");

/** [POST] /auth/forgot-password */
export const forgotPasswordPost = (req, res, next) => {
  const schema = Joi.object({
    email: emailSchema,
    role: roleSchema,
    turnstileToken: turnstileSchema,
  });

  const { error } = schema.validate(req.body);

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  next();
};

/** [POST] /auth/verify-otp */
export const verifyOtpPost = (req, res, next) => {
  const schema = Joi.object({
    email: emailSchema,
    role: roleSchema,
    /* `.trim()` trước `.pattern()`: mã copy từ email thường dính khoảng trắng
       đầu/cuối, và pattern chạy trên chuỗi chưa trim sẽ từ chối mã ĐÚNG. */
    otp: Joi.string()
      .trim()
      .required()
      .pattern(/^\d{8}$/)
      .messages({
        "string.empty": "Vui lòng nhập mã xác thực!",
        "string.pattern.base": "Mã xác thực phải gồm 8 chữ số!",
      }),
  });

  const { error, value } = schema.validate(req.body);

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  // Joi trả bản đã trim nhưng không sửa req.body — gán lại để controller dùng đúng.
  req.body.email = value.email;
  req.body.otp = value.otp;

  next();
};

/** [POST] /auth/reset-password */
export const resetPasswordPost = (req, res, next) => {
  const schema = Joi.object({
    /* Cùng bộ luật với lúc đăng ký, để không thể đặt mật khẩu yếu hơn
       mật khẩu mà hệ thống cho phép tạo mới. */
    password: Joi.string()
      .required()
      .min(8)
      .max(72)
      .custom((value, helpers) => {
        if (!/[A-Z]/.test(value)) return helpers.error("password.uppercase");
        if (!/[a-z]/.test(value)) return helpers.error("password.lowercase");
        if (!/\d/.test(value)) return helpers.error("password.number");
        if (!/[@$!%*?&]/.test(value)) return helpers.error("password.special");
        return value;
      })
      .messages({
        "string.empty": "Vui lòng nhập mật khẩu!",
        "string.min": "Mật khẩu phải chứa ít nhất 8 ký tự!",
        "string.max": "Mật khẩu không được vượt quá 72 ký tự!",
        "password.uppercase": "Mật khẩu phải chứa ít nhất một chữ cái in hoa!",
        "password.lowercase": "Mật khẩu phải chứa ít nhất một chữ cái thường!",
        "password.number": "Mật khẩu phải chứa ít nhất một chữ số!",
        "password.special": "Mật khẩu phải chứa ít nhất một ký tự đặc biệt!",
      }),
  });

  const { error } = schema.validate(req.body);

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  next();
};
