import { Router } from "express";
import * as adminController from "../controller/admin.controller.js";
import * as authMiddleware from "../middleware/auth.middleware.js";
import * as rateLimitMiddleware from "../middleware/rateLimit.middleware.js";
import { ADMIN_PERMISSIONS as P } from "../config/admin.js";

const router = Router();

const { verifyTokenAdmin, requirePermission } = authMiddleware;

/* Đăng nhập / đăng xuất / phiên hiện tại */
router.post("/login", rateLimitMiddleware.loginLimiter, adminController.loginPost);
router.post("/logout", adminController.logoutPost);
router.get("/me", verifyTokenAdmin, adminController.getMe);

/* Dashboard */
router.get(
  "/dashboard",
  verifyTokenAdmin,
  requirePermission(P.DASHBOARD_VIEW),
  adminController.getDashboard
);

/* Ứng viên */
router.get(
  "/users",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_READ),
  adminController.listUsers
);
router.get(
  "/users/:id",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_READ),
  adminController.getUser
);
router.patch(
  "/users/:id/lock",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_MANAGE),
  adminController.lockUser
);
router.patch(
  "/users/:id/unlock",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_MANAGE),
  adminController.unlockUser
);

/* Nhà tuyển dụng */
router.get(
  "/companies",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_READ),
  adminController.listCompanies
);
router.get(
  "/companies/:id",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_READ),
  adminController.getCompany
);
router.patch(
  "/companies/:id/lock",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_MANAGE),
  adminController.lockCompany
);
router.patch(
  "/companies/:id/unlock",
  verifyTokenAdmin,
  requirePermission(P.ACCOUNTS_MANAGE),
  adminController.unlockCompany
);

/* Tin tuyển dụng */
router.get(
  "/jobs",
  verifyTokenAdmin,
  requirePermission(P.JOBS_READ),
  adminController.listJobs
);
router.get(
  "/jobs/:id",
  verifyTokenAdmin,
  requirePermission(P.JOBS_READ),
  adminController.getJob
);
router.post(
  "/jobs/:id/remove",
  verifyTokenAdmin,
  requirePermission(P.JOBS_MODERATE),
  adminController.removeJob
);
router.post(
  "/jobs/:id/restore",
  verifyTokenAdmin,
  requirePermission(P.JOBS_MODERATE),
  adminController.restoreJob
);

/* Đơn nạp credit & đối soát VNPay */
router.post(
  "/orders/reconcile-pending",
  verifyTokenAdmin,
  requirePermission(P.ORDERS_RECONCILE),
  rateLimitMiddleware.walletLimiter,
  adminController.reconcilePending
);
router.get(
  "/orders",
  verifyTokenAdmin,
  requirePermission(P.ORDERS_READ),
  adminController.listOrders
);
router.get(
  "/orders/:id",
  verifyTokenAdmin,
  requirePermission(P.ORDERS_READ),
  adminController.getOrder
);
router.post(
  "/orders/:id/reconcile",
  verifyTokenAdmin,
  requirePermission(P.ORDERS_RECONCILE),
  rateLimitMiddleware.walletLimiter,
  adminController.reconcileOrder
);

/* Sổ cái credit & cộng credit thủ công */
router.get(
  "/credits/transactions",
  verifyTokenAdmin,
  requirePermission(P.CREDITS_READ),
  adminController.listCreditTransactions
);
router.post(
  "/credits/refund",
  verifyTokenAdmin,
  requirePermission(P.CREDITS_REFUND),
  rateLimitMiddleware.walletLimiter,
  adminController.refundCredits
);

/* Nhật ký thao tác quản trị */
router.get(
  "/audit-logs",
  verifyTokenAdmin,
  requirePermission(P.AUDIT_READ),
  adminController.listAuditLogs
);

export default router;
