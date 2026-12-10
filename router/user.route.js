import { Router } from "express";
import * as userController from "../controller/user.controller.js";
import * as candidateController from "../controller/candidate.controller.js";
import * as userValidate from "../validates/user.validate.js";
import * as recruitmentValidate from "../validates/recruitment.validate.js";
import * as twoFactorValidate from "../validates/twoFactor.validate.js";
import * as authMiddleware from "../middleware/auth.middleware.js";
import * as twoFactorMiddleware from "../middleware/twoFactor.middleware.js";
import * as uploadMiddleware from "../middleware/upload.middleware.js";
import * as rateLimitMiddleware from "../middleware/rateLimit.middleware.js";
import * as sanitizeMiddleware from "../middleware/sanitize.middleware.js";
import * as turnstileMiddleware from "../middleware/turnstile.middleware.js";
import { validateObjectId } from "../middleware/validateObjectId.middleware.js";

const router = Router();

router.post(
  "/register",
  rateLimitMiddleware.authLimiter,
  turnstileMiddleware.verifyTurnstile,
  userValidate.registerPost,
  userController.registerPost
);

/* Đăng nhập 2 bước:
   1. /login          : kiểm mật khẩu, gửi OTP về email, đặt cookie tạm 10 phút
   2. /verify-2fa     : kiểm OTP, phát cookie phiên `token` thật
   `resetLimiter` (10 lần / 15 phút) cho bước 2 vì mỗi lần thử là một lần dò
   8 chữ số; chặt hơn `authLimiter` để không brute-force được mã. */
router.post(
  "/login",
  rateLimitMiddleware.loginLimiter,
  userValidate.loginPost,
  userController.loginPost
);

router.post(
  "/verify-2fa",
  rateLimitMiddleware.verifyOtpLimiter,
  twoFactorValidate.verifyTwoFactorPost,
  twoFactorMiddleware.verifyPendingTwoFactor("user"),
  userController.verifyTwoFactorPost
);

router.post(
  "/resend-2fa",
  rateLimitMiddleware.verifyOtpLimiter,
  twoFactorMiddleware.verifyPendingTwoFactor("user"),
  userController.resendTwoFactorPost
);

router.patch(
  "/profile",
  authMiddleware.verifyTokenUser,
  rateLimitMiddleware.uploadLimiter,
  uploadMiddleware.image_parser.single("avatar"),
  sanitizeMiddleware.sanitizeMultipartBody,
  userController.Profile
);

router.get(
  "/cv/list",
  authMiddleware.verifyTokenUser,
  userController.listCV
);

/* Hồ sơ tìm việc: userId LUÔN lấy từ phiên, không đọc từ body. */
router.get(
  "/candidate-profile",
  authMiddleware.verifyTokenUser,
  candidateController.getProfile
);

router.patch(
  "/candidate-profile",
  authMiddleware.verifyTokenUser,
  recruitmentValidate.candidateProfilePatch,
  candidateController.patchProfile
);

router.get(
  "/recommended-companies",
  authMiddleware.verifyTokenUser,
  recruitmentValidate.recommendedCompaniesQuery,
  candidateController.recommendedCompanies
);

/* Hộp thư lời mời của ứng viên. */
router.get(
  "/invitations",
  authMiddleware.verifyTokenUser,
  recruitmentValidate.invitationListQuery,
  candidateController.listInvitations
);

router.patch(
  "/invitations/:id",
  authMiddleware.verifyTokenUser,
  validateObjectId(),
  recruitmentValidate.invitationRespond,
  candidateController.respondInvitation
);

export default router;
