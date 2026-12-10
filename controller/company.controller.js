import bcrypt from "bcryptjs";
import AccountCompany from "../model/account-company.model.js";
import JobCompany from "../model/job.model.js";
import Job from "../model/job.model.js";
import CV from "../model/cv.model.js";
import City from "../model/city.model.js";
import { issueSession } from "../helper/session.helper.js";
import {
  getLockRemainingMs,
  buildLockMessage,
  registerFailedLogin,
  clearLoginAttempts,
} from "../helper/lockout.helper.js";
import {
  createAndSendLoginOtp,
  verifyLoginOtp,
  getLoginOtpMessage,
  maskOtpEmail,
  isMfaRequired,
} from "../helper/twoFactor.helper.js";
import {
  setPendingCookie,
  clearPendingCookie,
} from "../middleware/twoFactor.middleware.js";
import {
  sanitizePlainText,
  sanitizeRichText,
} from "../helper/sanitize.helper.js";
import mongoose from "mongoose";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

/**
 * Field mô tả dài được phép chứa HTML định dạng (xuống dòng, danh sách, in đậm).
 * Mọi field khác là text thuần nên bị bỏ hết thẻ.
 * Dùng chung cho lúc GHI và lúc ĐỌC: dữ liệu cũ trong DB (lưu trước khi bật
 * sanitize) vẫn được làm sạch khi trả ra client.
 */
const RICH_TEXT_FIELDS = new Set(["description"]);

/** Làm sạch từng field chuỗi; field không phải chuỗi giữ nguyên. */
const cleanFields = (data) => {
  const output = {};
  for (const key of Object.keys(data)) {
    const value = data[key];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      output[key] = value;
      continue;
    }
    output[key] = RICH_TEXT_FIELDS.has(key)
      ? sanitizeRichText(value)
      : sanitizePlainText(value, 500);
  }
  return output;
};

/**
 * Turns whatever the form posted into a clean list of technology names.
 *
 * The old code split on `", "` only, so `ReactJS,NodeJS,MongoDB` typed without
 * spaces became one entry. Splitting on the comma and trimming handles both, and
 * dropping empties keeps a trailing comma from creating a blank tag.
 */
const splitTechnologies = (value) =>
  `${value ?? ""}`
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

export const registerPost = async (req, res) => {
  const password = req.body.password;
  // Tên công ty hiển thị công khai => lưu dạng text thuần, không chứa thẻ
  const companyName = sanitizePlainText(req.body.companyName, 200);
  // Chuẩn hóa email để tránh trùng lặp do hoa/thường
  const email = `${req.body.email}`.toLowerCase().trim();

  const existAccount = await AccountCompany.findOne({
    email: email,
  });

  if (existAccount) {
    res.json({
      code: "error",
      message: "Email đã tồn tại",
    });
    return;
  }

  // Mã hóa mật khẩu bcrypt
  const salt = await bcrypt.genSalt(10);
  const hashedPass = await bcrypt.hash(password, salt);

  const newAccount = new AccountCompany({
    companyName: companyName,
    email: email,
    password: hashedPass,
  });

  /* Bắt lỗi trùng key ở tầng DB (E11000) do unique index trên email, cho
     trường hợp hai request đăng ký cùng email gửi song song. */
  try {
    await newAccount.save();
  } catch (error) {
    if (error?.code === 11000) {
      res.json({
        code: "error",
        message: "Email đã tồn tại",
      });
      return;
    }
    throw error;
  }

  res.json({
    code: "success",
    message: "Đăng ký thành công",
  });
};

/**
 * [POST] /company/login — BƯỚC 1/2 của đăng nhập nhà tuyển dụng.
 * Cùng thiết kế với đăng nhập ứng viên: mật khẩu đúng chưa đủ, phải qua OTP email.
 */
export const loginPost = async (req, res) => {
  const { email, password } = req.body;
  const messageLoginFail = "Email hoặc mật khẩu không đúng !";

  try {
    const existAccount = await AccountCompany.findOne({
      email: `${email}`.toLowerCase().trim(),
    });

    if (!existAccount) {
      res.json({
        code: "error",
        message: messageLoginFail,
      });
      return;
    }

    const remainMs = getLockRemainingMs(existAccount);
    if (remainMs > 0) {
      res.json({
        code: "error",
        message: buildLockMessage(remainMs),
      });
      return;
    }

    const isPassValid = await bcrypt.compare(password, `${existAccount.password}`);

    if (!isPassValid) {
      const result = await registerFailedLogin(AccountCompany, existAccount.id);

      res.json({
        code: "error",
        message: result.locked
          ? buildLockMessage(result.remainMs)
          : messageLoginFail,
      });
      return;
    }

    await clearLoginAttempts(AccountCompany, existAccount.id);

    // Tắt 2FA có chủ đích (MFA_REQUIRED=false) => phát phiên ngay
    if (!isMfaRequired()) {
      issueSession(existAccount, "company", req, res);
      res.json({
        code: "success",
        requires2FA: false,
        message: "Đăng nhập thành công !",
      });
      return;
    }

    const sent = await createAndSendLoginOtp({
      email: existAccount.email,
      displayName: existAccount.companyName,
    });

    if (!sent) {
      res.json({
        code: "error",
        message:
          "Hệ thống chưa gửi được mã xác minh. Vui lòng thử lại sau hoặc liên hệ hỗ trợ!",
      });
      return;
    }

    const pendingToken = setPendingCookie(existAccount, "company", req, res);

    res.json({
      code: "success",
      requires2FA: true,
      message:
        "Mã xác minh đã được gửi tới email của bạn. Vui lòng nhập mã để hoàn tất đăng nhập!",
      email: maskOtpEmail(existAccount.email),
      /* Trả token chờ 2FA trong body: khi FE và API khác site, trình duyệt chặn
         cookie SameSite=Lax nên bước 2 không nhận lại được cookie. */
      pendingToken,
    });
  } catch (error) {
    console.error("[company-login]", error.message);
    res.json({
      code: "error",
      message: "Không thể đăng nhập. Vui lòng thử lại sau!",
    });
  }
};

/**
 * [POST] /company/verify-2fa — BƯỚC 2/2 của đăng nhập nhà tuyển dụng.
 * `verifyPendingTwoFactor("company")` đã nạp `req.account` từ cookie tạm.
 */
export const verifyTwoFactorPost = async (req, res) => {
  const otp = `${req.body.otp ?? ""}`.trim();

  try {
    const result = await verifyLoginOtp({
      email: `${req.account.email}`.toLowerCase().trim(),
      otp,
    });

    if (!result.ok) {
      if (result.reason === "missing" || result.reason === "too-many") {
        clearPendingCookie(req, res);
      }

      res.json({
        code: "error",
        message: getLoginOtpMessage(result.reason),
      });
      return;
    }

    clearPendingCookie(req, res);
    issueSession(req.account, "company", req, res);

    res.json({
      code: "success",
      message: "Đăng nhập thành công !",
    });
  } catch (error) {
    console.error("[company-verify-2fa]", error.message);
    res.json({
      code: "error",
      message: "Không thể xác minh. Vui lòng thử lại sau!",
    });
  }
};

/** [POST] /company/resend-2fa — gửi lại mã xác minh đăng nhập. */
export const resendTwoFactorPost = async (req, res) => {
  try {
    const sent = await createAndSendLoginOtp({
      email: req.account.email,
      displayName: req.account.companyName,
      force: true,
    });

    if (!sent) {
      res.json({
        code: "error",
        message: "Hệ thống chưa gửi được mã xác minh. Vui lòng thử lại sau!",
      });
      return;
    }

    const pendingToken = setPendingCookie(req.account, "company", req, res);

    res.json({
      code: "success",
      requires2FA: true,
      message: "Đã gửi lại mã xác minh. Vui lòng kiểm tra email!",
      email: maskOtpEmail(req.account.email),
      pendingToken,
    });
  } catch (error) {
    console.error("[company-resend-2fa]", error.message);
    res.json({
      code: "error",
      message: "Không thể gửi lại mã. Vui lòng thử lại sau!",
    });
  }
};

export const profilePatch = async (req, res) => {
  // Danh sách trường được phép cập nhật (chống mass-assignment)
  const fieldsAllow = [
    "companyName",
    "city",
    "address",
    "companyModel",
    "companyEmployees",
    "workingTime",
    "workOvertime",
    "description",
    "phone",
  ];

  const dataUpdate = {};
  for (const key of fieldsAllow) {
    if (req.body[key] !== undefined) {
      dataUpdate[key] = req.body[key];
    }
  }

  /* Làm sạch theo loại field: tên/địa chỉ/SĐT là text thuần, mô tả giữ HTML
     định dạng nhưng bỏ script/iframe/on*. */
  const cleanedUpdate = cleanFields(dataUpdate);

  if (req.file) {
    cleanedUpdate.logo = req.file.path;
  }

  if (!isValidId(req.account?.id)) {
    res.json({
      code: "error",
      message: "Tài khoản không hợp lệ!",
    });
    return;
  }

  await AccountCompany.updateOne(
    {
      _id: req.account.id,
    },
    cleanedUpdate
  );

  res.json({
    code: "success",
    message: "Cập nhật thành công!",
  });
};

export const jobCreate = async (req, res) => {
  try {
    const dataJob = {
      companyId: req.account.id, // Luôn lấy theo token, không tin dữ liệu client gửi
      title: sanitizePlainText(req.body.title, 200),
      salaryMin: Number(req.body.salaryMin) || 0,
      salaryMax: Number(req.body.salaryMax) || 0,
      currency: req.body.currency || "USD",
      position: sanitizePlainText(req.body.position, 100),
      workingForm: sanitizePlainText(req.body.workingForm, 100),
      /* Tên công nghệ là nhãn hiển thị: bỏ thẻ để một tag không chèn được mã vào
         mọi trang danh sách việc làm. */
      technologies: splitTechnologies(req.body.technologies)
        .map((item) => sanitizePlainText(item, 50))
        .filter(Boolean),
      description: sanitizeRichText(req.body.description),
      images: [],
    };

    // Xử lý mảng images
    if (req.files) {
      for (const file of req.files) {
        dataJob.images.push(file.path);
      }
    }

    const newRecord = new JobCompany(dataJob);
    await newRecord.save();

    res.json({
      code: "success",
      message: "Tạo công việc thành công!",
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Không thể tạo công việc. Vui lòng thử lại!",
    });
  }
};

export const jobList = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({
        code: "error",
        message: "Không thể lấy danh sách công việc. Vui lòng thử lại!",
      });
      return;
    }

    const find = {
      companyId: req.account.id,
    };
    const limitItems = 3;
    let page = 1;
    if (req.query.page) {
      const currentPage = parseInt(`${req.query.page}`);
      if (currentPage > 0) {
        page = currentPage;
      }
    }
    const totalRecord = await JobCompany.countDocuments(find);
    const totalPage = Math.ceil(totalRecord / limitItems);
    if (page > totalPage && totalPage !== 0) {
      page = totalPage;
    }
    const skip = (page - 1) * limitItems;
    const jobs = await JobCompany.find(find)
      .sort({
        createdAt: "desc",
      })
      .limit(limitItems)
      .skip(skip);

    const dataFinal = [];

    let city = null;
    if (isValidId(req.account.city)) {
      city = await City.findOne({
        _id: req.account.city,
      });
    }

    for (const item of jobs) {
      dataFinal.push({
        id: item.id,
        companyLogo: req.account.logo || "",
        title: sanitizePlainText(item.title, 200),
        companyName: sanitizePlainText(req.account.companyName, 200),
        salaryMin: item.salaryMin,
        salaryMax: item.salaryMax,
        currency: item.currency || "USD",
        position: sanitizePlainText(item.position, 100),
        workingForm: sanitizePlainText(item.workingForm, 100),
        companyCity: city?.name || "",
        technologies: (item.technologies || []).map((tech) =>
          sanitizePlainText(tech, 50)
        ),
      });
    }

    res.json({
      code: "success",
      message: "Lấy danh sách công việc thành công!",
      jobs: dataFinal,
      totalPage: totalPage,
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Không thể lấy danh sách công việc. Vui lòng thử lại!",
    });
  }
};

export const editJob = async (req, res) => {
  try {
    const id = req.params.id;

    if (!isValidId(id)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const jobDetail = await JobCompany.findOne({
      _id: id,
      companyId: req.account.id,
    });

    if (!jobDetail) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    /* Trả từng field đã làm sạch thay vì cả document: document có thể chứa dữ
       liệu cũ (lưu trước khi bật sanitize) hoặc field nội bộ không cần cho FE. */
    res.json({
      code: "success",
      message: "Thành công!",
      jobDetail: {
        id: jobDetail.id,
        title: sanitizePlainText(jobDetail.title, 200),
        salaryMin: jobDetail.salaryMin,
        salaryMax: jobDetail.salaryMax,
        currency: jobDetail.currency || "USD",
        position: sanitizePlainText(jobDetail.position, 100),
        workingForm: sanitizePlainText(jobDetail.workingForm, 100),
        technologies: (jobDetail.technologies || []).map((tech) =>
          sanitizePlainText(tech, 50)
        ),
        description: sanitizeRichText(jobDetail.description),
        images: jobDetail.images || [],
      },
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const editJobPatch = async (req, res) => {
  try {
    const id = req.params.id;

    if (!isValidId(id)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const jobDetail = await JobCompany.findOne({
      _id: id,
      companyId: req.account.id,
    });

    if (!jobDetail) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const dataUpdate = {
      title: sanitizePlainText(req.body.title, 200),
      salaryMin: Number(req.body.salaryMin) || 0,
      salaryMax: Number(req.body.salaryMax) || 0,
      currency: req.body.currency || jobDetail.currency || "USD",
      position: sanitizePlainText(req.body.position, 100),
      workingForm: sanitizePlainText(req.body.workingForm, 100),
      technologies: splitTechnologies(req.body.technologies)
        .map((item) => sanitizePlainText(item, 50))
        .filter(Boolean),
      description: sanitizeRichText(req.body.description),
      /* Keep the images already on the job. The previous version started from an
         empty array, so saving the form without uploading new pictures erased
         every image the employer had attached. */
      images: [...(jobDetail.images || [])],
    };

    // Ảnh mới được thêm vào sau ảnh cũ, không thay thế chúng
    if (req.files && req.files.length > 0) {
      for (const file of req.files) {
        dataUpdate.images.push(file.path);
      }
    }

    await JobCompany.updateOne(
      {
        _id: id,
        companyId: req.account.id,
      },
      dataUpdate
    );

    res.json({
      code: "success",
      message: "Cập nhật thành công!",
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const deleteJobDel = async (req, res) => {
  try {
    const id = req.params.id;

    if (!isValidId(id)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const jobDetail = await JobCompany.findOne({
      _id: id,
      companyId: req.account.id,
    });

    if (!jobDetail) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    await JobCompany.deleteOne({
      _id: id,
      companyId: req.account.id,
    });

    res.json({
      code: "success",
      message: "Đã xóa!",
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const list = async (req, res) => {
  let limitItems = 12;
  if (req.query.limitItems) {
    const limitQuery = parseInt(`${req.query.limitItems}`);
    // Chặn client truyền limitItems quá lớn gây quá tải server
    if (limitQuery > 0 && limitQuery <= 50) {
      limitItems = limitQuery;
    }
  }

  // pagination
  let page = 1;
  if (req.query.page) {
    const currentPage = parseInt(`${req.query.page}`);
    if (currentPage > 0) {
      page = currentPage;
    }
  }
  /* This endpoint lists companies, so the count has to come from the company
     collection. Counting Job here produced a page count for the wrong entity:
     ten companies and zero jobs rendered "0 pages", while two companies and fifty
     jobs offered five pages that were all empty. */
  const totalRecord = await AccountCompany.countDocuments({});
  const totalPage = Math.ceil(totalRecord / limitItems);
  if (page > totalPage && totalPage !== 0) {
    page = totalPage;
  }
  const skip = (page - 1) * limitItems;

  const companyList = await AccountCompany.find({})
    .sort({
      createdAt: "desc",
    })
    .limit(limitItems)
    .skip(skip);

  const companyListFinal = [];

  for (const item of companyList) {
    const dataItemFinal = {
      id: item.id,
      logo: item.logo,
      companyName: sanitizePlainText(item.companyName, 200),
      cityName: "",
      totalJob: 0,
    };

    if (isValidId(item.city)) {
      const city = await City.findOne({ _id: item.city });
      dataItemFinal.cityName = city?.name || "";
    }

    const totalJob = await Job.countDocuments({ companyId: item.id });
    dataItemFinal.totalJob = totalJob;

    companyListFinal.push(dataItemFinal);
  }

  res.json({
    code: "success",
    message: "Thành công!",
    companyList: companyListFinal,
  });
};

export const detail = async (req, res) => {
  try {
    const id = req.params.id;

    if (!isValidId(id)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const record = await AccountCompany.findOne({
      _id: id,
    });

    if (!record) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    // Thông tin công ty
    /* Làm sạch cả lúc ĐỌC: dữ liệu lưu trước khi bật sanitize vẫn nằm trong DB,
       nên chuỗi trả ra client phải được làm sạch lại (defense in depth). */
    const companyDetail = {
      id: record.id,
      logo: record.logo || "",
      companyName: sanitizePlainText(record.companyName, 200),
      address: sanitizePlainText(record.address, 500),
      companyModel: sanitizePlainText(record.companyModel, 100),
      companyEmployees: sanitizePlainText(record.companyEmployees, 100),
      workingTime: sanitizePlainText(record.workingTime, 100),
      workOvertime: sanitizePlainText(record.workOvertime, 100),
      description: sanitizeRichText(record.description),
    };

    // Danh sách việc làm
    const jobList = await Job.find({
      companyId: record.id,
    }).sort({
      createdAt: "desc",
    });

    const dataFinal = [];

    const city = await (isValidId(record.city)
      ? City.findOne({
          _id: record.city,
        })
      : null);

    for (const item of jobList) {
      dataFinal.push({
        id: item.id,
        companyLogo: record.logo || "",
        title: sanitizePlainText(item.title, 200),
        companyName: sanitizePlainText(record.companyName, 200),
        salaryMin: item.salaryMin,
        salaryMax: item.salaryMax,
        currency: item.currency || "USD",
        position: sanitizePlainText(item.position, 100),
        workingForm: sanitizePlainText(item.workingForm, 100),
        companyCity: city?.name || "",
        technologies: (item.technologies || []).map((tech) =>
          sanitizePlainText(tech, 50)
        ),
      });
    }

    res.json({
      code: "success",
      message: "Thành công!",
      companyDetail: companyDetail,
      jobList: dataFinal,
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const listCV = async (req, res) => {
  try {
    const companyId = req.account.id;

    if (!isValidId(companyId)) {
      res.json({
        code: "error",
        message: "Có lỗi xảy ra!",
      });
      return;
    }

    const Listjobs = await Job.find({ companyId: companyId });
    const JobID = Listjobs.map((item) => item.id);
    const listCV = await CV.find({ jobId: { $in: JobID } }).sort({
      createdAt: "desc",
    });

    const dataFinal = [];

    for (const item of listCV) {
      const dataItemFinal = {
        id: item.id,
        jobTitle: "",
        fullName: sanitizePlainText(item.fullName, 100),
        email: sanitizePlainText(item.email, 200),
        phone: sanitizePlainText(item.phone, 30),
        jobSalaryMin: 0,
        jobSalaryMax: 0,
        jobCurrency: "USD",
        jobPosition: "",
        jobWorkingForm: "",
        viewed: item.viewed,
        status: item.status,
      };

      let infoJob = null;
      if (isValidId(item.jobId)) {
        infoJob = await Job.findOne({
          _id: item.jobId,
        });
      }

      if (infoJob) {
        dataItemFinal.jobTitle = sanitizePlainText(infoJob.title, 200);
        dataItemFinal.jobSalaryMin = Number(infoJob.salaryMin) || 0;
        dataItemFinal.jobSalaryMax = Number(infoJob.salaryMax) || 0;
        dataItemFinal.jobCurrency = infoJob.currency || "USD";
        dataItemFinal.jobPosition = sanitizePlainText(infoJob.position, 100);
        dataItemFinal.jobWorkingForm = sanitizePlainText(
          infoJob.workingForm,
          100
        );
      }

      dataFinal.push(dataItemFinal);
    }

    res.json({
      code: "success",
      message: "Lấy danh sách CV thành công!",
      listCV: dataFinal,
    });
  } catch (error) {
    res.status(500).json({
      code: "error",
      message: "Có lỗi xảy ra!",
    });
  }
};

export const detailCV = async (req, res) => {
  try {
    const companyId = req.account.id;
    const cvId = req.params.id;

    if (!isValidId(cvId)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const infoCV = await CV.findOne({
      _id: cvId,
    });

    if (!infoCV) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const infoJob = isValidId(infoCV.jobId)
      ? await Job.findOne({
          _id: infoCV.jobId,
          companyId: companyId,
        })
      : null;

    if (!infoJob) {
      res.json({
        code: "error",
        message: "Không có quyền truy cập!",
      });
      return;
    }

    const dataFinalCV = {
      fullName: sanitizePlainText(infoCV.fullName, 100),
      email: sanitizePlainText(infoCV.email, 200),
      phone: sanitizePlainText(infoCV.phone, 30),
      fileCV: infoCV.fileCV,
    };

    const dataFinalJob = {
      id: infoJob.id,
      title: sanitizePlainText(infoJob.title, 200),
      salaryMin: infoJob.salaryMin,
      salaryMax: infoJob.salaryMax,
      currency: infoJob.currency || "USD",
      position: sanitizePlainText(infoJob.position, 100),
      workingForm: sanitizePlainText(infoJob.workingForm, 100),
      technologies: (infoJob.technologies || []).map((tech) =>
        sanitizePlainText(tech, 50)
      ),
    };

    // GET chỉ đọc. Đánh dấu đã xem là PATCH có CSRF và cùng kiểm tra sở hữu ở trên.
    if (req.method === "PATCH") {
      await CV.updateOne({ _id: cvId }, { viewed: true });
    }

    res.json({
      code: "success",
      message: "Thành công!",
      infoCV: dataFinalCV,
      infoJob: dataFinalJob,
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const changeStatusCVPatch = async (req, res) => {
  try {
    const companyId = req.account.id;
    const status = req.body.action;
    const cvId = req.body.id;

    // Chỉ cho phép 2 trạng thái hợp lệ
    if (!["approved", "rejected"].includes(status)) {
      res.json({
        code: "error",
        message: "Trạng thái không hợp lệ!",
      });
      return;
    }

    if (!isValidId(cvId)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const infoCV = await CV.findOne({
      _id: cvId,
    });

    if (!infoCV) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const infoJob = isValidId(infoCV.jobId)
      ? await Job.findOne({
          _id: infoCV.jobId,
          companyId: companyId,
        })
      : null;

    if (!infoJob) {
      res.json({
        code: "error",
        message: "Không có quyền truy cập!",
      });
      return;
    }

    await CV.updateOne({ _id: cvId }, { status: status });
    res.json({ code: "success", message: "Thành công!" });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const deleteCVDel = async (req, res) => {
  try {
    const companyId = req.account.id;
    const cvId = req.params.id;

    if (!isValidId(cvId)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const infoCV = await CV.findOne({
      _id: cvId,
    });

    if (!infoCV) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const infoJob = isValidId(infoCV.jobId)
      ? await Job.findOne({
          _id: infoCV.jobId,
          companyId: companyId,
        })
      : null;

    if (!infoJob) {
      res.json({
        code: "error",
        message: "Không có quyền truy cập!",
      });
      return;
    }

    await CV.deleteOne({
      _id: cvId,
    });

    res.json({
      code: "success",
      message: "Đã xóa!",
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};
