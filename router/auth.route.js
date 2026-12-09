import { Router } from "express";
import * as authController from "../controller/auth.controller.js";
import * as passwordController from "../controller/password.controller.js";
import * as passwordValidate from "../validates/password.validate.js";
import * as rateLimitMiddleware from "../middleware/rateLimit.middleware.js";
import * as turnstileMiddleware from "../middleware/turnstile.middleware.js";

const router = Router();

router.get("/check", authController.check);
router.get("/logout", (req, res) => {
  res.set("Allow", "POST");
  res.status(405).json({ code: "error", message: "Vui lòng dùng POST để đăng xuất!" });
});
router.post("/logout", authController.logout);

/* Quên mật khẩu — 3 bước.
   `forgotPasswordLimiter` (10 lần / 15 phút) chặn spam gửi mail và không ăn
   quota của đăng ký/đăng nhập; `resetLimiter` chặt hơn cho bước nhập OTP, vì
   mỗi lần thử là một lần dò 8 chữ số.

   Bước 1 còn phải qua Cloudflare Turnstile (`verifyTurnstile`) giống hệt
   `/user/register` và `/company/register`: mỗi request ở bước này là một email
   THẬT được gửi đi, nên bot có thể dùng nó làm máy bắn mail/phá uy tín domain
   gửi. Rate limit theo IP không chặn được bot đến từ nhiều IP. */
router.post(
  "/forgot-password",
  rateLimitMiddleware.forgotPasswordLimiter,
  turnstileMiddleware.verifyTurnstile,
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
