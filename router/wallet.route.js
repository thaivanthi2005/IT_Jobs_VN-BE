import { Router } from "express";
import * as walletController from "../controller/wallet.controller.js";
import * as walletValidate from "../validates/wallet.validate.js";
import * as authMiddleware from "../middleware/auth.middleware.js";
import * as rateLimitMiddleware from "../middleware/rateLimit.middleware.js";

const router = Router();

/*
 * Callback VNPay (GET) — xác thực bằng chữ ký HMAC-SHA512 trong query, không
 * dùng cookie phiên để tránh lỗi SameSite khi trình duyệt quay lại từ VNPay.
 * Vì là GET nên không vướng CSRF.
 */
router.get("/vnpay-return", walletController.vnpayReturn);
router.get("/vnpay-ipn", walletController.vnpayIpn);

router.get("/", authMiddleware.verifyTokenCompany, walletController.getWallet);

router.get(
  "/orders",
  authMiddleware.verifyTokenCompany,
  walletController.listOrders
);

router.get(
  "/orders/:id",
  authMiddleware.verifyTokenCompany,
  walletController.getOrder
);

router.post(
  "/orders/:id/reconcile",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.walletLimiter,
  walletController.reconcileOrder
);

router.post(
  "/orders/:id/receipt",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.walletLimiter,
  walletController.resendReceipt
);

router.get(
  "/transactions",
  authMiddleware.verifyTokenCompany,
  walletController.listTransactions
);

router.post(
  "/topup",
  authMiddleware.verifyTokenCompany,
  rateLimitMiddleware.walletLimiter,
  walletValidate.topupCreate,
  walletController.createTopup
);

router.get(
  "/notifications",
  authMiddleware.verifyTokenCompany,
  walletController.listNotifications
);

router.patch(
  "/notifications/read-all",
  authMiddleware.verifyTokenCompany,
  walletController.markNotificationsRead
);

export default router;
