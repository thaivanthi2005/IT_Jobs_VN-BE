import Joi from "joi";
import { SUPPORTED_CURRENCIES } from "../config/currency.js";

export const applyPost = (req, res, next) => {
  const schema = Joi.object({
    jobId: Joi.string()
      .required()
      .pattern(/^[0-9a-fA-F]{24}$/)
      .messages({
        "string.empty": "Không tìm thấy công việc này!",
        "string.pattern.base": "Id công việc không hợp lệ!",
      }),
    fullName: Joi.string()
      .required()
      .min(5)
      .max(50)
      .messages({
        "string.empty": "Vui lòng nhập họ tên!",
        "string.min": "Họ tên phải có ít nhất 5 ký tự!",
        "string.max": "Họ tên không được vượt quá 50 ký tự!",
      }),
    email: Joi.string()
      .required()
      .email()
      .messages({
        "string.empty": "Vui lòng nhập email!",
        "string.email": "Email không đúng định dạng!",
      }),
    phone: Joi.string()
      .required()
      .custom((value, helpers) => {
        if (!/(84|0[3|5|7|8|9])+([0-9]{8})\b/g.test(value)) {
          return helpers.error("phone.invalid");
        }
        return value;
      })
      .messages({
        "string.empty": "Vui lòng nhập số điện thoại!",
        "phone.invalid": "Số điện thoại không đúng định dạng!",
      }),
    fileCV: Joi.string().allow(""),
  });

  const { error } = schema.validate(req.body);

  if (error) {
    const errorMessage = error.details[0].message;
    res.json({
      code: "error",
      message: errorMessage,
    });
    return;
  }

  next();
};

// Dùng chung cho tạo mới và cập nhật tin tuyển dụng
export const jobPost = (req, res, next) => {
  const schema = Joi.object({
    title: Joi.string()
      .required()
      .min(5)
      .max(200)
      .messages({
        "string.empty": "Vui lòng nhập tên công việc!",
        "string.min": "Tên công việc phải có ít nhất 5 ký tự!",
        "string.max": "Tên công việc không được vượt quá 200 ký tự!",
      }),
    salaryMin: Joi.number().min(0).max(Number.MAX_SAFE_INTEGER).empty("").default(0)
      .messages({
        "number.base": "Lương tối thiểu phải là số!",
        "number.min": "Lương tối thiểu không được âm!",
      }),
    salaryMax: Joi.number().min(0).max(Number.MAX_SAFE_INTEGER).empty("").default(0)
      .messages({
        "number.base": "Lương tối đa phải là số!",
        "number.min": "Lương tối đa không được âm!",
      }),
    currency: Joi.string().valid(...SUPPORTED_CURRENCIES).messages({
      "any.only": "Loại tiền tệ không được hỗ trợ!",
    }),
    position: Joi.string().required().max(100).messages({
      "string.empty": "Vui lòng nhập cấp bậc!",
      "string.max": "Cấp bậc không được vượt quá 100 ký tự!",
    }),
    workingForm: Joi.string().required().max(100).messages({
      "string.empty": "Vui lòng nhập hình thức làm việc!",
      "string.max": "Hình thức làm việc không được vượt quá 100 ký tự!",
    }),
    technologies: Joi.string().allow("").max(500).messages({
      "string.max": "Danh sách công nghệ không được vượt quá 500 ký tự!",
    }),
    description: Joi.string().allow("").max(20000).messages({
      "string.max": "Mô tả không được vượt quá 20000 ký tự!",
    }),
    /* Thời hạn đăng tin có phí: 30 ngày = 49 credit, 60 ngày = 79 credit.
       Chỉ áp dụng khi TẠO tin; khi sửa tin controller bỏ qua field này. */
    durationDays: Joi.number().valid(30, 60).default(30).messages({
      "any.only": "Thời hạn đăng tin chỉ hỗ trợ 30 hoặc 60 ngày!",
      "number.base": "Thời hạn đăng tin không hợp lệ!",
    }),
  });

  const { error, value } = schema.validate(req.body);

  if (error) {
    res.json({
      code: "error",
      message: error.details[0].message,
    });
    return;
  }

  if (value.salaryMin && value.salaryMax && value.salaryMin > value.salaryMax) {
    res.json({ code: "error", message: "Lương tối đa phải lớn hơn hoặc bằng lương tối thiểu!" });
    return;
  }

  req.body = value;
  next();
};

/** Body cho POST /company/job/boost/:id */
export const boostJob = (req, res, next) => {
  const schema = Joi.object({
    packageId: Joi.string()
      .valid("daily", "prepaid7", "prepaid30")
      .required()
      .messages({
        "any.only": "Gói đẩy tin không hợp lệ!",
        "any.required": "Vui lòng chọn gói đẩy tin!",
        "string.empty": "Vui lòng chọn gói đẩy tin!",
      }),
  });

  const { error, value } = schema.validate(req.body || {}, {
    abortEarly: true,
    stripUnknown: true,
    convert: true,
  });

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  req.body = value;
  next();
};
