import Joi from "joi";
import { SUPPORTED_CURRENCIES } from "../config/currency.js";
import {
  POSITION_VALUES,
  WORKING_FORM_VALUES,
  INVITATION_STATUSES,
  CANDIDATE_INVITATION_STATUSES,
  COMPANY_INVITATION_STATUSES,
} from "../config/recruitment.js";

const objectId = Joi.string()
  .pattern(/^[0-9a-fA-F]{24}$/)
  .messages({
    "string.pattern.base": "Id không hợp lệ!",
    "string.empty": "Id không hợp lệ!",
  });

/**
 * Gắn kết quả validate vào `req.validatedQuery` thay vì ghi đè `req.query`:
 * Express 5 định nghĩa `req.query` là getter trên prototype nên không gán trực
 * tiếp được (xem ghi chú trong `sanitize.middleware.js`).
 */
const validateQuery = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.query, {
    abortEarly: true,
    stripUnknown: true,
    convert: true,
  });

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  req.validatedQuery = value;
  next();
};

const validateBody = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.body, {
    abortEarly: true,
    stripUnknown: false,
    convert: true,
  });

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  req.body = value;
  next();
};

// Giới hạn page size phía server: client không kéo được toàn bộ collection.
const paginationSchema = {
  page: Joi.number().integer().min(1).default(1),
  limitItems: Joi.number().integer().min(1).max(30).default(10),
};

/**
 * PATCH /user/candidate-profile
 *
 * Cho phép lưu BẢN NHÁP (không bắt buộc field nào) — chỉ khi bật
 * `isDiscoverable` controller mới kiểm tra field tối thiểu. Không nhận
 * userId/companyId/role/timestamps từ client: Joi bỏ các key lạ.
 */
export const candidateProfilePatch = validateBody(
  Joi.object({
    headline: Joi.string().allow("").max(120).messages({
      "string.max": "Chức danh không được vượt quá 120 ký tự!",
    }),
    summary: Joi.string().allow("").max(2000).messages({
      "string.max": "Giới thiệu bản thân không được vượt quá 2000 ký tự!",
    }),
    technologies: Joi.array()
      .items(Joi.string().allow("").max(50))
      .max(20)
      .messages({
        "array.max": "Chỉ được khai báo tối đa 20 kỹ năng!",
        "array.base": "Kỹ năng không đúng định dạng!",
        "string.max": "Mỗi kỹ năng không được vượt quá 50 ký tự!",
      }),
    position: Joi.string()
      .valid(...POSITION_VALUES)
      .allow("")
      .messages({ "any.only": "Cấp bậc không hợp lệ!" }),
    yearsExperience: Joi.number().min(0).max(60).empty("").messages({
      "number.base": "Số năm kinh nghiệm phải là số!",
      "number.min": "Số năm kinh nghiệm không được âm!",
      "number.max": "Số năm kinh nghiệm không được vượt quá 60!",
    }),
    city: Joi.string()
      .allow("")
      .custom((value, helpers) => {
        if (!value) return value;
        if (!/^[0-9a-fA-F]{24}$/.test(value)) return helpers.error("city.invalid");
        return value;
      })
      .messages({ "city.invalid": "Thành phố không hợp lệ!" }),
    workingForm: Joi.string()
      .valid(...WORKING_FORM_VALUES)
      .allow("")
      .messages({ "any.only": "Hình thức làm việc không hợp lệ!" }),
    expectedSalaryMin: Joi.number()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .empty("")
      .messages({
        "number.base": "Lương mong muốn tối thiểu phải là số!",
        "number.min": "Lương mong muốn tối thiểu không được âm!",
      }),
    expectedSalaryMax: Joi.number()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .empty("")
      .messages({
        "number.base": "Lương mong muốn tối đa phải là số!",
        "number.min": "Lương mong muốn tối đa không được âm!",
      }),
    expectedSalaryCurrency: Joi.string()
      .valid(...SUPPORTED_CURRENCIES)
      .allow("")
      .messages({ "any.only": "Loại tiền tệ không được hỗ trợ!" }),
    isDiscoverable: Joi.boolean().messages({
      "boolean.base": "Trạng thái hiển thị không hợp lệ!",
    }),
  })
    .custom((value, helpers) => {
      if (
        value.expectedSalaryMin !== undefined &&
        value.expectedSalaryMax !== undefined &&
        value.expectedSalaryMin > value.expectedSalaryMax
      ) {
        return helpers.error("any.invalid");
      }
      return value;
    })
    .messages({
      "any.invalid":
        "Lương mong muốn tối đa phải lớn hơn hoặc bằng lương tối thiểu!",
    })
    .min(1)
);

/** GET /user/recommended-companies (pagination) */
export const recommendedCompaniesQuery = validateQuery(
  Joi.object({
    page: paginationSchema.page,
    limitItems: Joi.number().integer().min(1).max(12).default(6),
  })
);

/** GET /company/candidates — bộ lọc MVP của trang tìm ứng viên. */
export const candidateSearchQuery = validateQuery(
  Joi.object({
    keyword: Joi.string().allow("").max(100).messages({
      "string.max": "Từ khoá không được vượt quá 100 ký tự!",
    }),
    technologies: Joi.string().allow("").max(300).messages({
      "string.max": "Danh sách kỹ năng không được vượt quá 300 ký tự!",
    }),
    position: Joi.string()
      .valid(...POSITION_VALUES)
      .allow("")
      .messages({ "any.only": "Cấp bậc không hợp lệ!" }),
    workingForm: Joi.string()
      .valid(...WORKING_FORM_VALUES)
      .allow("")
      .messages({ "any.only": "Hình thức làm việc không hợp lệ!" }),
    city: Joi.string()
      .allow("")
      .custom((value, helpers) => {
        if (!value) return value;
        if (!/^[0-9a-fA-F]{24}$/.test(value)) return helpers.error("city.invalid");
        return value;
      })
      .messages({ "city.invalid": "Thành phố không hợp lệ!" }),
    minYears: Joi.number().min(0).max(60).empty("").messages({
      "number.base": "Số năm kinh nghiệm phải là số!",
      "number.min": "Số năm kinh nghiệm không được âm!",
      "number.max": "Số năm kinh nghiệm không được vượt quá 60!",
    }),
    maxYears: Joi.number().min(0).max(60).empty("").messages({
      "number.base": "Số năm kinh nghiệm phải là số!",
      "number.min": "Số năm kinh nghiệm không được âm!",
      "number.max": "Số năm kinh nghiệm không được vượt quá 60!",
    }),
    page: paginationSchema.page,
    limitItems: Joi.number().integer().min(1).max(24).default(9),
  })
    .custom((value, helpers) => {
      if (
        value.minYears !== undefined &&
        value.maxYears !== undefined &&
        value.minYears > value.maxYears
      ) {
        return helpers.error("any.invalid");
      }
      return value;
    })
    .messages({
      "any.invalid": "Số năm kinh nghiệm tối thiểu không được lớn hơn tối đa!",
    })
);

/** GET /company/candidates/recommended?jobId=... */
export const recommendedCandidatesQuery = validateQuery(
  Joi.object({
    jobId: objectId.required().messages({
      "any.required": "Vui lòng chọn công việc để xem đề xuất!",
      "string.empty": "Vui lòng chọn công việc để xem đề xuất!",
    }),
    page: paginationSchema.page,
    limitItems: Joi.number().integer().min(1).max(20).default(6),
  })
);

/** GET /company/list — bổ sung tìm theo tên, thành phố, có tin tuyển dụng. */
export const companyListQuery = validateQuery(
  Joi.object({
    keyword: Joi.string().allow("").max(100).messages({
      "string.max": "Từ khoá không được vượt quá 100 ký tự!",
    }),
    city: Joi.string().allow("").max(100).messages({
      "string.max": "Tên thành phố không hợp lệ!",
    }),
    hasJobs: Joi.boolean().default(false).messages({
      "boolean.base": "Bộ lọc tin tuyển dụng không hợp lệ!",
    }),
    page: Joi.number().integer().min(1).default(1),
    limitItems: Joi.number().integer().min(1).max(50).default(12),
  })
);

/** GET /company/invitations|/user/invitations */
export const invitationListQuery = validateQuery(
  Joi.object({
    status: Joi.string()
      .valid(...INVITATION_STATUSES)
      .allow("")
      .messages({ "any.only": "Trạng thái không hợp lệ!" }),
    page: paginationSchema.page,
    limitItems: Joi.number().integer().min(1).max(30).default(10),
  })
);

/** POST /company/invitations */
export const invitationCreate = validateBody(
  Joi.object({
    candidateId: objectId.required().messages({
      "any.required": "Vui lòng chọn ứng viên!",
      "string.empty": "Vui lòng chọn ứng viên!",
    }),
    jobId: objectId.required().messages({
      "any.required": "Vui lòng chọn công việc!",
      "string.empty": "Vui lòng chọn công việc!",
    }),
    message: Joi.string().allow("").max(1000).messages({
      "string.max": "Lời nhắn không được vượt quá 1000 ký tự!",
    }),
  })
);

/** PATCH /company/invitations/:id — công ty chỉ được rút lời mời còn chờ. */
export const invitationWithdraw = validateBody(
  Joi.object({
    status: Joi.string()
      .valid(...COMPANY_INVITATION_STATUSES)
      .required()
      .messages({
        "any.only": "Công ty chỉ có thể rút lời mời đang chờ!",
        "any.required": "Trạng thái không hợp lệ!",
      }),
  })
);

/** PATCH /user/invitations/:id — ứng viên chấp nhận hoặc từ chối. */
export const invitationRespond = validateBody(
  Joi.object({
    status: Joi.string()
      .valid(...CANDIDATE_INVITATION_STATUSES)
      .required()
      .messages({
        "any.only": "Trạng thái phản hồi không hợp lệ!",
        "any.required": "Trạng thái phản hồi không hợp lệ!",
      }),
  })
);
