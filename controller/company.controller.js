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
import { escapeRegex } from "../helper/recruitment.helper.js";
import {
  POSTING_PACKAGES,
  DAY_MS,
  insufficientCreditMessage,
} from "../config/credits.js";
import {
  debitCredits,
  creditCredits,
  refundPrepaidBoost,
  getWalletBalance,
} from "../service/credit.service.js";
import {
  isJobBoosted,
  isJobExpired,
  getEmployerJobStatus,
  sortJobsForPublicDisplay,
  publicJobFilter,
} from "../helper/job.helper.js";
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

    // Tài khoản bị quản trị viên khoá thì dừng ở đây, không phát phiên/OTP
    if (existAccount.isActive === false) {
      res.json({
        code: "error",
        message: "Tài khoản đã bị khoá. Vui lòng liên hệ bộ phận hỗ trợ!",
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
    const companyId = req.account.id;
    const durationDays = POSTING_PACKAGES[`${req.body.durationDays}`]
      ? Number(req.body.durationDays)
      : 30;
    const postingPackage = POSTING_PACKAGES[durationDays];
    const now = new Date();
    // Tạo sẵn _id để dùng làm idempotencyKey cho giao dịch trừ credit.
    const jobId = new mongoose.Types.ObjectId();
    const title = sanitizePlainText(req.body.title, 200);

    const dataJob = {
      _id: jobId,
      companyId, // Luôn lấy theo token, không tin dữ liệu client gửi
      title,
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
      // Vòng đời tin & phí đăng tin
      status: "active",
      durationDays: postingPackage.durationDays,
      postingCredits: postingPackage.credits,
      expiresAt: new Date(now.getTime() + postingPackage.durationDays * DAY_MS),
      removedAt: null,
      boostMode: "none",
      boostStartedAt: null,
      boostUntil: null,
      boostPackageDays: 0,
      boostCreditsPaid: 0,
      autoRenewBoost: false,
      boostChargeSeq: 0,
    };

    // Xử lý mảng images
    if (req.files) {
      for (const file of req.files) {
        dataJob.images.push(file.path);
      }
    }

    /* Trừ credit trước khi lưu tin: thao tác nguyên tử, không bao giờ âm ví.
       Credit đăng tin KHÔNG được hoàn khi nhà tuyển dụng gỡ tin sau này. */
    let debit;
    try {
      debit = await debitCredits({
        companyId,
        credits: postingPackage.credits,
        type: "job_post",
        description: `Đăng tin "${title}" ${postingPackage.durationDays} ngày`,
        idempotencyKey: `job_post:${jobId}`,
        meta: { jobId: `${jobId}`, durationDays: postingPackage.durationDays },
      });
    } catch (error) {
      if (error?.code === "INSUFFICIENT_CREDITS") {
        res.json({
          code: "error",
          message: insufficientCreditMessage(
            postingPackage.credits,
            error.balance,
            `đăng tin ${postingPackage.durationDays} ngày`
          ),
        });
        return;
      }
      throw error;
    }

    const newRecord = new JobCompany(dataJob);
    try {
      await newRecord.save();
    } catch (error) {
      // Lưu tin thất bại => hoàn lại credit vừa trừ để không mất tiền oan.
      if (debit && !debit.duplicate) {
        await creditCredits({
          companyId,
          credits: postingPackage.credits,
          type: "job_post_refund",
          description: `Hoàn credit do đăng tin "${title}" không thành công`,
          idempotencyKey: `job_post_refund:${jobId}`,
          meta: { jobId: `${jobId}` },
        }).catch((refundError) =>
          console.error("[job-create-refund]", refundError.message)
        );
      }
      throw error;
    }

    res.json({
      code: "success",
      message:
        `Tạo công việc thành công! Đã trừ ${postingPackage.credits} credit ` +
        `cho thời hạn ${postingPackage.durationDays} ngày.`,
      balance: debit.balance,
      job: {
        id: `${jobId}`,
        durationDays: postingPackage.durationDays,
        creditsCharged: postingPackage.credits,
        expiresAt: dataJob.expiresAt,
      },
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
      // Tin đã gỡ được giữ trong DB nhưng ẩn khỏi danh sách quản lý.
      status: { $ne: "removed" },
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

    const now = new Date();
    for (const item of jobs) {
      const boosted = isJobBoosted(item, now);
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
        // Thông tin phí đăng tin / hạn tin / đẩy TOP cho trang quản lý
        status: getEmployerJobStatus(item, now),
        durationDays: Number(item.durationDays) || 30,
        postingCredits: Number(item.postingCredits) || 0,
        expiresAt: item.expiresAt || null,
        createdAt: item.createdAt,
        boosted,
        boostMode: boosted ? item.boostMode || "none" : "none",
        boostStartedAt: boosted ? item.boostStartedAt || null : null,
        boostUntil: boosted ? item.boostUntil || null : null,
        boostPackageDays: boosted ? Number(item.boostPackageDays) || 0 : 0,
        boostCreditsPaid: boosted ? Number(item.boostCreditsPaid) || 0 : 0,
        autoRenewBoost: Boolean(boosted && item.autoRenewBoost),
      });
    }

    res.json({
      code: "success",
      message: "Lấy danh sách công việc thành công!",
      jobs: dataFinal,
      totalPage: totalPage,
      balance: await getWalletBalance(req.account.id),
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

    if (!jobDetail || jobDetail.status === "removed") {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    if (isJobExpired(jobDetail)) {
      res.json({
        code: "error",
        message: "Tin tuyển dụng đã hết hạn, không thể chỉnh sửa!",
      });
      return;
    }

    /* Trả từng field đã làm sạch thay vì cả document: document có thể chứa dữ
       liệu cũ (lưu trước khi bật sanitize) hoặc field nội bộ không cần cho FE. */
    const boosted = isJobBoosted(jobDetail);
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
        durationDays: Number(jobDetail.durationDays) || 30,
        postingCredits: Number(jobDetail.postingCredits) || 0,
        expiresAt: jobDetail.expiresAt || null,
        boosted,
        boostMode: boosted ? jobDetail.boostMode || "none" : "none",
        boostUntil: boosted ? jobDetail.boostUntil || null : null,
        autoRenewBoost: Boolean(boosted && jobDetail.autoRenewBoost),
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

    if (!jobDetail || jobDetail.status === "removed") {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    if (isJobExpired(jobDetail)) {
      res.json({
        code: "error",
        message: "Tin tuyển dụng đã hết hạn, không thể chỉnh sửa!",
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

/**
 * [DELETE] /company/job/delete/:id — "gỡ" tin tuyển dụng.
 *
 * Không xoá cứng: chuyển status -> "removed" để ẩn khỏi công khai và dừng mọi
 * khoản trừ đẩy tin hàng ngày, nhưng vẫn giữ dữ liệu trong DB.
 * - Credit đăng tin: không hoàn.
 * - Đẩy tin theo ngày: dừng ngay, không hoàn (chưa trả trước).
 * - Đẩy tin trả trước còn hạn: hoàn 50% giá trị những ngày chưa dùng vào ví.
 */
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

    const now = new Date();
    /* Claim nguyên tử trạng thái "removed": nếu 2 request gỡ cùng lúc thì chỉ
       request đầu nhận được document cũ và được hoàn tiền 1 lần. */
    const jobDetail = await JobCompany.findOneAndUpdate(
      {
        _id: id,
        companyId: req.account.id,
        status: { $ne: "removed" },
      },
      {
        $set: {
          status: "removed",
          removedAt: now,
          autoRenewBoost: false,
          boostMode: "none",
          boostUntil: null,
          boostStartedAt: null,
          boostPackageDays: 0,
          boostCreditsPaid: 0,
          boostExpiryNotifiedAt: null,
        },
        $inc: { boostChargeSeq: 1 },
      },
      { new: false }
    );

    if (!jobDetail) {
      res.json({
        code: "error",
        message: "Không tìm thấy công việc này hoặc tin đã được gỡ!",
      });
      return;
    }

    const refund = await refundPrepaidBoost({ job: jobDetail, now, reason: "job_removed" });

    let message = "Đã gỡ tin tuyển dụng!";
    if (refund.refundCredits > 0) {
      message +=
        ` Hoàn ${refund.refundCredits} credit (50% giá trị ${refund.unusedDays} ` +
        `ngày đẩy TOP chưa dùng; đã dùng ${refund.usedDays}/${refund.packageDays} ngày).`;
    } else if (jobDetail.boostMode === "daily" && isJobBoosted(jobDetail, now)) {
      message += " Đã dừng trừ credit đẩy tin hàng ngày.";
    }

    res.json({
      code: "success",
      message,
      balance: refund.balance,
      refund: {
        credits: refund.refundCredits,
        usedDays: refund.usedDays,
        unusedDays: refund.unusedDays,
        packageDays: refund.packageDays,
        packageCredits: refund.packageCredits,
        unusedValue: refund.unusedValue,
      },
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Không thể gỡ tin tuyển dụng. Vui lòng thử lại!",
    });
  }
};

export const list = async (req, res) => {
  try {
    /* Bộ lọc bổ sung cho trang danh sách công ty. Validator ở route đã chuẩn
       hoá và giới hạn; đọc từ `req.validatedQuery` (Express 5 không cho gán
       lại `req.query`). */
    const source = req.validatedQuery || {};
    const keyword = sanitizePlainText(source.keyword ?? req.query.keyword, 100);
    const city = `${source.city ?? req.query.city ?? ""}`.trim();
    const hasJobs = source.hasJobs === true;
    let limitItems = Number(source.limitItems) || 12;
    if (limitItems < 1 || limitItems > 50) limitItems = 12;
    let page = Number(source.page) || 1;
    if (page < 1) page = 1;

    const filter = {};

    if (keyword) {
      filter.companyName = new RegExp(escapeRegex(keyword), "i");
    }

    if (city) {
      /* Nhận cả ObjectId lẫn tên thành phố để không phá vỡ client cũ. */
      if (isValidId(city)) {
        filter.city = city;
      } else {
        const matchedCities = await City.find(
          { name: new RegExp(escapeRegex(city), "i") },
          { _id: 1 }
        ).lean();
        filter.city = { $in: matchedCities.map((item) => `${item._id}`) };
      }
    }

    const listNow = new Date();
    if (hasJobs) {
      /* Chỉ công ty có ít nhất một tin còn hiển thị công khai. */
      const grouped = await Job.aggregate([
        {
          $match: {
            companyId: { $type: "string" },
            ...publicJobFilter(listNow),
          },
        },
        { $group: { _id: "$companyId" } },
      ]);
      filter._id = {
        $in: grouped.map((item) => item._id).filter(isValidId),
      };
    }

    const totalRecord = await AccountCompany.countDocuments(filter);
    const totalPage = Math.ceil(totalRecord / limitItems);
    if (page > totalPage && totalPage !== 0) page = totalPage;
    const skip = (page - 1) * limitItems;

    const companyList = await AccountCompany.find(filter, {
      companyName: 1,
      logo: 1,
      city: 1,
    })
      .sort({ createdAt: "desc", _id: -1 })
      .limit(limitItems)
      .skip(skip)
      .lean();

    const companyIds = companyList.map((item) => `${item._id}`);
    const cityIds = companyList.map((item) => `${item.city}`).filter(isValidId);

    /* Gộp query thành phố và đếm job để tránh N+1 khi trang có nhiều card. */
    const [cities, jobTotals] = await Promise.all([
      cityIds.length
        ? City.find({ _id: { $in: cityIds } }, { name: 1 }).lean()
        : [],
      companyIds.length
        ? Job.aggregate([
            {
              $match: {
                companyId: { $in: companyIds },
                ...publicJobFilter(listNow),
              },
            },
            { $group: { _id: "$companyId", total: { $sum: 1 } } },
          ])
        : [],
    ]);
    const cityMap = new Map(cities.map((item) => [`${item._id}`, item.name]));
    const jobMap = new Map(
      jobTotals.map((item) => [`${item._id}`, Number(item.total) || 0])
    );

    const companyListFinal = companyList.map((item) => ({
      id: `${item._id}`,
      logo: item.logo || "",
      companyName: sanitizePlainText(item.companyName, 200),
      cityName: sanitizePlainText(cityMap.get(`${item.city}`), 100),
      totalJob: jobMap.get(`${item._id}`) || 0,
    }));

    res.json({
      code: "success",
      message: "Thành công!",
      companyList: companyListFinal,
      page,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[company-list]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy danh sách công ty. Vui lòng thử lại!",
    });
  }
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

    // Danh sách việc làm: ẩn tin đã gỡ / hết hạn, tin đang đẩy TOP xếp trước
    const now = new Date();
    const jobList = sortJobsForPublicDisplay(
      await Job.find({
        companyId: record.id,
        ...publicJobFilter(now),
      }).lean(),
      now
    );

    const dataFinal = [];

    const city = await (isValidId(record.city)
      ? City.findOne({
          _id: record.city,
        })
      : null);

    for (const item of jobList) {
      const boosted = isJobBoosted(item, now);
      dataFinal.push({
        id: `${item._id}`,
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
        boosted,
        boostUntil: boosted ? item.boostUntil : null,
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
