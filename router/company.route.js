import { Router } from "express";
import * as companyValidate from "../validates/company.validate.js";
import * as recruitmentValidate from "../validates/recruitment.validate.js";
import * as jobValidate from "../validates/job.validate.js";
import * as twoFactorValidate from "../validates/twoFactor.validate.js";
import * as companyController from "../controller/company.controller.js";
import * as boostController from "../controller/boost.controller.js";
import * as recruitmentController from "../controller/recruitment.controller.js";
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
  companyValidate.registerPost,
  companyController.registerPost
);

/* Đăng nhập 2 bước, cùng thiết kế với `/user/login` + `/user/verify-2fa`. */
router.post(
  "/login",
  rateLimitMiddleware.loginLimiter,
  companyValidate.loginPost,
  companyController.loginPost
);

router.post(
  "/verify-2fa",
  rateLimitMiddleware.verifyOtpLimiter,
  twoFactorValidate.verifyTwoFactorPost,
  twoFactorMiddleware.verifyPendingTwoFactor("company"),
  companyController.verifyTwoFactorPost
);

router.post(
  "/resend-2fa",
  rateLimitMiddleware.verifyOtpLimiter,
  twoFactorMiddleware.verifyPendingTwoFactor("company"),
  companyController.resendTwoFactorPost
);

router.patch(
  "/profile",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.uploadLimiter,
  uploadMiddleware.image_parser.single("logo"),
  sanitizeMiddleware.sanitizeMultipartBody,
  companyController.profilePatch
);

router.post(
  "/job/create",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.uploadLimiter,
  uploadMiddleware.image_parser.array("images", 8),
  sanitizeMiddleware.sanitizeMultipartBody,
  jobValidate.jobPost,
  companyController.jobCreate
);

router.get(
  "/job/list",
  authMiddleware.verifyTokenCompany,
  companyController.jobList
);

router.get(
  "/job/edit/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  companyController.editJob
);

router.patch(
  "/job/edit/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  rateLimitMiddleware.uploadLimiter,
  uploadMiddleware.image_parser.array("images", 8),
  sanitizeMiddleware.sanitizeMultipartBody,
  jobValidate.jobPost,
  companyController.editJobPatch
);

/* Đẩy tin lên TOP: trả credit (gói ngày hoặc trả trước) và gỡ đẩy. */
router.post(
  "/job/boost/:id",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.walletLimiter,
  validateObjectId(),
  jobValidate.boostJob,
  boostController.boostJob
);

router.delete(
  "/job/boost/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  boostController.unboostJob
);

/* Gỡ tin: ẩn tin (không xoá cứng), dừng trừ đẩy ngày, hoàn 50% ngày chưa dùng
   nếu đang đẩy gói trả trước. */
router.delete(
  "/job/delete/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  companyController.deleteJobDel
);

router.get("/list", recruitmentValidate.companyListQuery, companyController.list);

router.get("/detail/:id", validateObjectId(), companyController.detail);

/* Tìm ứng viên: route cố định `/recommended` PHẢI đứng trước `/:id`. */
router.get(
  "/candidates",
  authMiddleware.verifyTokenCompany,
  recruitmentValidate.candidateSearchQuery,
  recruitmentController.searchCandidates
);

router.get(
  "/candidates/recommended",
  authMiddleware.verifyTokenCompany,
  recruitmentValidate.recommendedCandidatesQuery,
  recruitmentController.recommendedCandidates
);

router.get(
  "/candidates/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  recruitmentController.candidateDetail
);

/* Danh sách job của chính công ty cho form mời ứng tuyển. */
router.get(
  "/job/options",
  authMiddleware.verifyTokenCompany,
  recruitmentController.jobOptions
);

/* Lời mời ứng tuyển do công ty gửi. */
router.get(
  "/invitations",
  authMiddleware.verifyTokenCompany,
  recruitmentValidate.invitationListQuery,
  recruitmentController.listInvitations
);

router.post(
  "/invitations",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.invitationLimiter,
  recruitmentValidate.invitationCreate,
  recruitmentController.createInvitation
);

router.patch(
  "/invitations/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  recruitmentValidate.invitationWithdraw,
  recruitmentController.withdrawInvitation
);

router.get(
  "/cv/list",
  authMiddleware.verifyTokenCompany,
  companyController.listCV
);

router.get(
  "/cv/detail/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  companyController.detailCV
);

router.patch(
  "/cv/detail/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  companyController.detailCV
);

router.patch(
  "/cv/change-status",
  authMiddleware.verifyTokenCompany,
  companyController.changeStatusCVPatch
);

router.delete(
  "/cv/delete/:id",
  authMiddleware.verifyTokenCompany,
  validateObjectId(),
  companyController.deleteCVDel
);

export default router;
