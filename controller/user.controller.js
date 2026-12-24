import bcrypt from "bcryptjs";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import Job from "../model/job.model.js";
import CV from "../model/cv.model.js";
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
import { sanitizePlainText } from "../helper/sanitize.helper.js";
import mongoose from "mongoose";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

export const registerPost = async (req, res) => {
  const password = req.body.password;
  // Họ tên hiển thị công khai => lưu dạng text thuần, không chứa thẻ
  const fullName = sanitizePlainText(req.body.fullName, 100);
  // Chuẩn hóa email để tránh trùng lặp do hoa/thường
  const email = `${req.body.email}`.toLowerCase().trim();

  const existAccount = await AccountUser.findOne({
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

  const newAccount = new AccountUser({
    fullName: fullName,
    email: email,
    password: hashedPass,
  });

  /* Bắt lỗi trùng key ở tầng DB (E11000): unique index chặn trường hợp hai
     request đăng ký cùng email gửi song song, khi mà cả hai đều đã vượt qua
     bước findOne phía trên. Không bắt thì rơi vào handler 500 chung. */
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
 * [POST] /user/login — BƯỚC 1/2 của đăng nhập.
 *
 * Kiểm mật khẩu, sau đó KHÔNG phát phiên ngay mà gửi mã OTP về email và trả về
 * `requires2FA`. Phiên thật chỉ được phát ở `/user/verify-2fa` khi mã đúng.
 *
 * Thông báo lỗi khi sai mật khẩu luôn giống nhau để không dò được email tồn tại.
 * Bộ đếm sai được gắn với tài khoản (`loginAttempts`) nên đổi IP không né được.
 */
export const loginPost = async (req, res) => {
  const { email, password } = req.body;
  const messageLoginFail = "Email hoặc mật khẩu không đúng !";

  try {
    const existAccount = await AccountUser.findOne({
      email: `${email}`.toLowerCase().trim(),
    });

    if (!existAccount) {
      res.json({
        code: "error",
        message: messageLoginFail,
      });
      return;
    }

    // Đang bị khoá vì nhập sai quá nhiều lần: chặn trước khi so mật khẩu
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
      const result = await registerFailedLogin(AccountUser, existAccount.id);

      // Vừa chạm ngưỡng => thông báo khoá luôn, để người dùng biết vì sao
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

    // Mật khẩu đúng: mở khoá và xoá bộ đếm
    await clearLoginAttempts(AccountUser, existAccount.id);

    /* Trường hợp tắt 2FA có chủ đích (MFA_REQUIRED=false): phát phiên ngay.
       Mặc định luôn bật, nên nhánh này chỉ dùng khi demo offline. */
    if (!isMfaRequired()) {
      issueSession(existAccount, "user", req, res);
      res.json({
        code: "success",
        requires2FA: false,
        message: "Đăng nhập thành công !",
      });
      return;
    }

    // BƯỚC 2: gửi mã xác minh về email
    const sent = await createAndSendLoginOtp({
      email: existAccount.email,
      displayName: existAccount.fullName,
    });

    if (!sent) {
      res.json({
        code: "error",
        message:
          "Hệ thống chưa gửi được mã xác minh. Vui lòng thử lại sau hoặc liên hệ hỗ trợ!",
      });
      return;
    }

    // Cookie tạm 10 phút, KHÔNG phải phiên đăng nhập (purpose: 2fa-pending)
    const pendingToken = setPendingCookie(existAccount, "user", req, res);

    res.json({
      code: "success",
      requires2FA: true,
      message:
        "Mã xác minh đã được gửi tới email của bạn. Vui lòng nhập mã để hoàn tất đăng nhập!",
      email: maskOtpEmail(existAccount.email),
      /* Trả token chờ 2FA trong body: khi FE và API khác site, trình duyệt chặn
         cookie SameSite=Lax nên bước 2 không nhận lại được cookie. FE gửi lại
         token này kèm mã OTP. Token vẫn chỉ dùng được cho /verify-2fa. */
      pendingToken,
    });
  } catch (error) {
    console.error("[user-login]", error.message);
    res.json({
      code: "error",
      message: "Không thể đăng nhập. Vui lòng thử lại sau!",
    });
  }
};

/**
 * [POST] /user/verify-2fa — BƯỚC 2/2 của đăng nhập.
 *
 * `verifyPendingTwoFactor("user")` đã xác thực cookie tạm và nạp `req.account`,
 * nên ở đây chỉ cần kiểm mã. Mã đúng thì phát phiên thật (`token`) kèm
 * `tokenVersion` hiện tại, đồng thời xoá cookie tạm.
 */
export const verifyTwoFactorPost = async (req, res) => {
  const otp = `${req.body.otp ?? ""}`.trim();

  try {
    const result = await verifyLoginOtp({
      email: `${req.account.email}`.toLowerCase().trim(),
      otp,
    });

    if (!result.ok) {
      // Mã sai hết hạn/lượt thì bỏ luôn phiên chờ để buộc đăng nhập lại từ đầu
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
    issueSession(req.account, "user", req, res);

    res.json({
      code: "success",
      message: "Đăng nhập thành công !",
    });
  } catch (error) {
    console.error("[user-verify-2fa]", error.message);
    res.json({
      code: "error",
      message: "Không thể xác minh. Vui lòng thử lại sau!",
    });
  }
};

/** [POST] /user/resend-2fa — gửi lại mã khi mã cũ hết hạn hoặc không tới. */
export const resendTwoFactorPost = async (req, res) => {
  try {
    const sent = await createAndSendLoginOtp({
      email: req.account.email,
      displayName: req.account.fullName,
      force: true,
    });

    if (!sent) {
      res.json({
        code: "error",
        message: "Hệ thống chưa gửi được mã xác minh. Vui lòng thử lại sau!",
      });
      return;
    }

    // Gia hạn cookie tạm thêm 10 phút kể từ lần gửi lại
    const pendingToken = setPendingCookie(req.account, "user", req, res);

    res.json({
      code: "success",
      requires2FA: true,
      message: "Đã gửi lại mã xác minh. Vui lòng kiểm tra email!",
      email: maskOtpEmail(req.account.email),
      pendingToken,
    });
  } catch (error) {
    console.error("[user-resend-2fa]", error.message);
    res.json({
      code: "error",
      message: "Không thể gửi lại mã. Vui lòng thử lại sau!",
    });
  }
};

export const Profile = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({
        code: "error",
        message: "Tài khoản không hợp lệ!",
      });
      return;
    }

    // Chỉ cho phép cập nhật các trường hồ sơ, tránh ghi đè email/password/_id
    const dataUpdate = {
      fullName: sanitizePlainText(req.body.fullName, 100),
      phone: sanitizePlainText(req.body.phone, 30),
    };

    // Bỏ các trường client không gửi lên (khác với gửi chuỗi rỗng để xoá trắng)
    for (const key of Object.keys(dataUpdate)) {
      if (req.body[key] === undefined) delete dataUpdate[key];
    }

    if (req.file) {
      dataUpdate.avatar = req.file.path;
    }

    await AccountUser.updateOne(
      {
        _id: req.account.id,
      },
      dataUpdate
    );

    res.json({
      code: "success",
      message: "Cập nhật thành công ",
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Không thể cập nhật hồ sơ. Vui lòng thử lại!",
    });
  }
};

export const listCV = async (req, res) => {
  try {
    const userEmail = req.account.email;

    const listCV = await CV.find({
      email: userEmail,
    }).sort({
      createdAt: "desc",
    });

    const dataFinal = [];

    for (const item of listCV) {
      const dataItemFinal = {
        id: item.id,
        jobTitle: "",
        companyName: "",
        jobSalaryMin: 0,
        jobSalaryMax: 0,
        jobCurrency: "USD",
        jobPosition: "",
        jobWorkingForm: "",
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

        const infoCompany = isValidId(infoJob.companyId)
          ? await AccountCompany.findOne({
              _id: infoJob.companyId,
            })
          : null;

        if (infoCompany) {
          dataItemFinal.companyName = sanitizePlainText(
            infoCompany.companyName,
            200
          );
          dataFinal.push(dataItemFinal);
        }
      }
    }

    res.json({
      code: "success",
      message: "Lấy danh sách CV thành công!",
      listCV: dataFinal,
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Không thể lấy danh sách CV. Vui lòng thử lại!",
    });
  }
};
