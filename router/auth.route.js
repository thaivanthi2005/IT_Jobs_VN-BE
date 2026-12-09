import { Router } from "express";
import * as authController from "../controller/auth.controller.js";
import * as passwordController from "../controller/password.controller.js";
import * as passwordValidate from "../validates/password.validate.js";
import * as rateLimitMiddleware from "../middleware/rateLimit.middleware.js";

const router = Router();

router.get("/check", authController.check);
router.get("/logout", authController.logout);

/* Quên mật khẩu — 3 bước.
   `forgotPasswordLimiter` (10 lần / 15 phút) chặn spam gửi mail và không ăn
   quota của đăng ký/đăng nhập; `resetLimiter` chặt hơn cho bước nhập OTP, vì
   mỗi lần thử là một lần dò 8 chữ số. */
router.post(
  "/forgot-password",
  rateLimitMiddleware.forgotPasswordLimiter,
  passwordValidate.forgotPasswordPost,
  passwordController.forgotPasswordPost
);

router.post(
  "/verify-otp",
  rateLimitMiddleware.resetLimiter,
  passwordValidate.verifyOtpPost,
  passwordController.verifyOtpPost
);

router.post(
  "/reset-password",
  rateLimitMiddleware.resetLimiter,
  passwordValidate.resetPasswordPost,
  passwordController.resetPasswordPost
);

export default router;
