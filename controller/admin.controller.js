import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import AccountAdmin from "../model/account-admin.model.js";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import Job from "../model/job.model.js";
import TopupOrder, {
  TOPUP_ORDER_STATUSES,
  TOPUP_RECONCILE_STATUSES,
} from "../model/topup-order.model.js";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction, {
  CREDIT_TRANSACTION_TYPES,
} from "../model/credit-transaction.model.js";
import Notification from "../model/notification.model.js";
import AdminAuditLog from "../model/admin-audit-log.model.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
import { issueSession } from "../helper/session.helper.js";
import {
  getLockRemainingMs,
  buildLockMessage,
  registerFailedLogin,
  clearLoginAttempts,
} from "../helper/lockout.helper.js";
import {
  getAdminPermissions,
  getAdminRoleLabel,
} from "../config/admin.js";
import { DAY_MS } from "../config/credits.js";
import { isJobExpired, isJobBoosted } from "../helper/job.helper.js";
import { sanitizePlainText } from "../helper/sanitize.helper.js";
import {
  createNotification,
  creditCredits,
  getWalletBalance,
} from "../service/credit.service.js";
import {
  reconcileTopupOrder,
  reconcilePendingTopupOrders,
} from "../service/topupOrder.service.js";
import { writeAdminAudit } from "../service/adminAudit.service.js";
import {
  isValidId,
  parsePagination,
  normalizePage,
  escapeSearch,
  parseOptionalDate,
  getClientIp,
  getVietnamDayStart,
  getVietnamMonthStart,
  formatVietnamDateKey,
  toAdminOrderDto,
  toAdminTransactionDto,
} from "./admin.helpers.js";

const toAdminInfo = (admin) => ({
  id: `${admin._id ?? admin.id}`,
  fullName: sanitizePlainText(admin.fullName || "", 100) || "Quản trị viên",
  email: admin.email,
  role: admin.role,
  roleLabel: getAdminRoleLabel(admin.role),
  permissions: getAdminPermissions(admin.role),
});

const toUserDto = (user) => ({
  id: `${user._id}`,
  fullName: sanitizePlainText(user.fullName || "", 100),
  email: user.email || "",
  phone: sanitizePlainText(user.phone || "", 30),
  avatar: user.avatar || "",
  isActive: user.isActive !== false,
  locked: user.isActive === false,
  lockedAt: user.lockedAt || null,
  lockedReason: sanitizePlainText(user.lockedReason || "", 300),
  lockedBy: user.lockedBy || "",
  loginAttempts: Number(user.loginAttempts) || 0,
  lockUntil: user.lockUntil || null,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

const toCompanyDto = (company, extra = {}) => ({
  id: `${company._id}`,
  companyName: sanitizePlainText(company.companyName || "", 200),
  email: company.email || "",
  phone: sanitizePlainText(company.phone || "", 30),
  city: company.city || "",
  address: sanitizePlainText(company.address || "", 300),
  logo: company.logo || "",
  isActive: company.isActive !== false,
  locked: company.isActive === false,
  lockedAt: company.lockedAt || null,
  lockedReason: sanitizePlainText(company.lockedReason || "", 300),
  lockedBy: company.lockedBy || "",
  loginAttempts: Number(company.loginAttempts) || 0,
  lockUntil: company.lockUntil || null,
  createdAt: company.createdAt,
  updatedAt: company.updatedAt,
  ...extra,
});

const effectiveJobStatus = (job, now = new Date()) => {
  if (job?.status === "removed") return "removed";
  if (job?.status === "expired" || isJobExpired(job, now)) return "expired";
  return "active";
};

const toJobDto = (job, company = null, now = new Date()) => ({
  id: `${job._id}`,
  title: sanitizePlainText(job.title || "", 200),
  companyId: `${job.companyId || ""}`,
  companyName: sanitizePlainText(company?.companyName || "", 200),
  companyEmail: company?.email || "",
  companyLogo: company?.logo || "",
  salaryMin: Number(job.salaryMin) || 0,
  salaryMax: Number(job.salaryMax) || 0,
  currency: job.currency || "USD",
  position: job.position || "",
  workingForm: job.workingForm || "",
  technologies: Array.isArray(job.technologies) ? job.technologies : [],
  status: effectiveJobStatus(job, now),
  rawStatus: job.status || "active",
  removedBy: job.removedBy || "",
  removalReason: sanitizePlainText(job.removalReason || "", 300),
  removedAt: job.removedAt || null,
  moderatedBy: job.moderatedBy || "",
  moderatedAt: job.moderatedAt || null,
  durationDays: Number(job.durationDays) || 30,
  postingCredits: Number(job.postingCredits) || 0,
  expiresAt: job.expiresAt || null,
  boosted: isJobBoosted(job, now),
  boostMode: job.boostMode || "none",
  boostStartedAt: job.boostStartedAt || null,
  boostUntil: job.boostUntil || null,
  boostPackageDays: Number(job.boostPackageDays) || 0,
  boostCreditsPaid: Number(job.boostCreditsPaid) || 0,
  autoRenewBoost: Boolean(job.autoRenewBoost),
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
});

const toAuditDto = (log) => ({
  id: `${log._id}`,
  adminId: log.adminId,
  adminEmail: log.adminEmail || "",
  adminRole: log.adminRole || "",
  action: log.action,
  targetType: log.targetType || "",
  targetId: log.targetId || "",
  description: sanitizePlainText(log.description || "", 500),
  metadata: log.metadata || {},
  createdAt: log.createdAt,
});

const readPaginationMeta = (page, limitItems, totalRecord) => {
  const totalPage = Math.ceil(totalRecord / limitItems);
  const safePage = normalizePage(page, totalPage);
  return { page: safePage, skip: (safePage - 1) * limitItems, totalPage };
};

const fetchCompaniesMap = async (ids = []) => {
  const unique = [...new Set(ids.map((id) => `${id}`).filter(isValidId))];
  if (!unique.length) return new Map();
  const companies = await AccountCompany.find(
    { _id: { $in: unique } },
    { companyName: 1, email: 1, logo: 1, phone: 1, city: 1 }
  ).lean();
  return new Map(companies.map((item) => [`${item._id}`, item]));
};

/* ------------------------------------------------------------------ */
/* Xác thực quản trị                                                    */
/* ------------------------------------------------------------------ */

/** [POST] /admin/login — đăng nhập quản trị (rate limit + khoá theo tài khoản). */
export const loginPost = async (req, res) => {
  const email = `${req.body?.email ?? ""}`.toLowerCase().trim();
  const password = `${req.body?.password ?? ""}`;
  const messageLoginFail = "Email hoặc mật khẩu không đúng!";

  try {
    if (!email || !password) {
      res.json({ code: "error", message: "Vui lòng nhập đầy đủ email và mật khẩu!" });
      return;
    }

    const existAccount = await AccountAdmin.findOne({ email });
    if (!existAccount) {
      res.json({ code: "error", message: messageLoginFail });
      return;
    }

    const remainMs = getLockRemainingMs(existAccount);
    if (remainMs > 0) {
      res.json({ code: "error", message: buildLockMessage(remainMs) });
      return;
    }

    const isPassValid = await bcrypt.compare(password, `${existAccount.password}`);
    if (!isPassValid) {
      const result = await registerFailedLogin(AccountAdmin, existAccount.id);
      res.json({
        code: "error",
        message: result.locked ? buildLockMessage(result.remainMs) : messageLoginFail,
      });
      return;
    }

    if (existAccount.isActive === false) {
      res.json({
        code: "error",
        message: "Tài khoản quản trị đã bị vô hiệu hoá. Vui lòng liên hệ quản trị tối cao!",
      });
      return;
    }

    await clearLoginAttempts(AccountAdmin, existAccount.id);
    await AccountAdmin.updateOne(
      { _id: existAccount._id },
      { $set: { lastLoginAt: new Date() } }
    );

    issueSession(existAccount, "admin", req, res);
    res.json({
      code: "success",
      message: "Đăng nhập quản trị thành công!",
      infoAdmin: toAdminInfo(existAccount),
    });
  } catch (error) {
    console.error("[admin-login]", error.message);
    res.json({ code: "error", message: "Không thể đăng nhập lúc này. Vui lòng thử lại!" });
  }
};

/** [POST] /admin/logout */
export const logoutPost = async (req, res) => {
  res.clearCookie("token", getCookieOptions(undefined, req));
  res.json({ code: "success", message: "ĐĂNG XUẤT THÀNH CÔNG" });
};

/** [GET] /admin/me */
export const getMe = async (req, res) => {
  res.json({
    code: "success",
    message: "Thành công!",
    infoAdmin: toAdminInfo(req.account),
  });
};

/* ------------------------------------------------------------------ */
/* Dashboard                                                            */
/* ------------------------------------------------------------------ */

/** [GET] /admin/dashboard — số liệu tổng hợp doanh thu & vận hành. */
export const getDashboard = async (req, res) => {
  try {
    const now = new Date();
    const dayStart = getVietnamDayStart(now);
    const monthStart = getVietnamMonthStart(now);
    const chartStart = getVietnamDayStart(new Date(now.getTime() - 13 * DAY_MS));

    const [
      userTotal,
      userLocked,
      companyTotal,
      companyLocked,
      jobTotal,
      jobActive,
      jobExpired,
      jobRemoved,
      jobBoosted,
      orderStatusAgg,
      paidAgg,
      todayPaidAgg,
      monthPaidAgg,
      revenueByPackAgg,
      pendingAgg,
      walletAgg,
      txByTypeAgg,
      chartOrders,
      recentOrders,
      recentTransactions,
      topCompaniesAgg,
    ] = await Promise.all([
      AccountUser.countDocuments({}),
      AccountUser.countDocuments({ isActive: false }),
      AccountCompany.countDocuments({}),
      AccountCompany.countDocuments({ isActive: false }),
      Job.countDocuments({}),
      Job.countDocuments({
        status: { $ne: "removed" },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
      }),
      Job.countDocuments({
        status: { $ne: "removed" },
        expiresAt: { $lte: now },
      }),
      Job.countDocuments({ status: "removed" }),
      Job.countDocuments({
        status: { $ne: "removed" },
        boostUntil: { $gt: now },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
      }),
      TopupOrder.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 }, amountVnd: { $sum: "$amountVnd" } } },
      ]),
      TopupOrder.aggregate([
        { $match: { status: "paid" } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
          },
        },
      ]),
      TopupOrder.aggregate([
        { $match: { status: "paid", paidAt: { $gte: dayStart } } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
          },
        },
      ]),
      TopupOrder.aggregate([
        { $match: { status: "paid", paidAt: { $gte: monthStart } } },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
          },
        },
      ]),
      TopupOrder.aggregate([
        { $match: { status: "paid" } },
        {
          $group: {
            _id: "$packId",
            packName: { $first: "$packName" },
            count: { $sum: 1 },
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
          },
        },
        { $sort: { amountVnd: -1 } },
      ]),
      TopupOrder.aggregate([
        { $match: { status: "pending" } },
        { $group: { _id: null, count: { $sum: 1 }, amountVnd: { $sum: "$amountVnd" } } },
      ]),
      CreditWallet.aggregate([
        {
          $group: {
            _id: null,
            balance: { $sum: "$balance" },
            wallets: { $sum: 1 },
          },
        },
      ]),
      CreditTransaction.aggregate([
        {
          $group: {
            _id: { type: "$type", direction: "$direction" },
            amount: { $sum: "$amount" },
            count: { $sum: 1 },
          },
        },
      ]),
      TopupOrder.find({ status: "paid", paidAt: { $gte: chartStart } })
        .select({ amountVnd: 1, paidAt: 1, credits: 1 })
        .lean(),
      TopupOrder.find({})
        .sort({ createdAt: -1, _id: -1 })
        .limit(5)
        .lean(),
      CreditTransaction.find({})
        .sort({ createdAt: -1, _id: -1 })
        .limit(5)
        .lean(),
      TopupOrder.aggregate([
        { $match: { status: "paid" } },
        {
          $group: {
            _id: "$companyId",
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
            orders: { $sum: 1 },
          },
        },
        { $sort: { amountVnd: -1 } },
        { $limit: 5 },
      ]),
    ]);

    const orderCounts = { all: 0, pending: 0, paid: 0, failed: 0, cancelled: 0 };
    for (const row of orderStatusAgg) {
      if (row?._id in orderCounts) orderCounts[row._id] = row.count || 0;
      orderCounts.all += row.count || 0;
    }

    const paid = paidAgg[0] || { count: 0, amountVnd: 0, credits: 0 };
    const today = todayPaidAgg[0] || { count: 0, amountVnd: 0, credits: 0 };
    const month = monthPaidAgg[0] || { count: 0, amountVnd: 0, credits: 0 };
    const pending = pendingAgg[0] || { count: 0, amountVnd: 0 };
    const wallets = walletAgg[0] || { balance: 0, wallets: 0 };

    const creditsByType = {
      topup: 0,
      job_post: 0,
      boost_daily: 0,
      boost_prepaid: 0,
      boost_refund: 0,
      admin_refund: 0,
      job_post_refund: 0,
    };
    for (const row of txByTypeAgg) {
      const type = row?._id?.type;
      if (type in creditsByType) creditsByType[type] = Number(row.amount) || 0;
    }

    const spentOnJobs = creditsByType.job_post || 0;
    const spentOnBoost = (creditsByType.boost_daily || 0) + (creditsByType.boost_prepaid || 0);
    const refunded = (creditsByType.boost_refund || 0) + (creditsByType.admin_refund || 0);

    const dayKeys = [];
    const dayMap = new Map();
    for (let i = 13; i >= 0; i -= 1) {
      const key = formatVietnamDateKey(new Date(now.getTime() - i * DAY_MS));
      dayKeys.push(key);
      dayMap.set(key, { date: key, amountVnd: 0, orders: 0, credits: 0 });
    }
    for (const order of chartOrders) {
      const when = order.paidAt || order.createdAt;
      if (!when) continue;
      const key = formatVietnamDateKey(when);
      const bucket = dayMap.get(key);
      if (!bucket) continue;
      bucket.amountVnd += Number(order.amountVnd) || 0;
      bucket.credits += Number(order.credits) || 0;
      bucket.orders += 1;
    }
    const revenueByDay = dayKeys.map((key) => dayMap.get(key));

    const [recentOrderCompanies, recentTxCompanies, topCompanies] = await Promise.all([
      fetchCompaniesMap(recentOrders.map((item) => item.companyId)),
      fetchCompaniesMap(recentTransactions.map((item) => item.companyId)),
      fetchCompaniesMap(topCompaniesAgg.map((item) => item._id)),
    ]);

    res.json({
      code: "success",
      message: "Thành công!",
      metrics: {
        users: {
          total: userTotal,
          active: userTotal - userLocked,
          locked: userLocked,
        },
        companies: {
          total: companyTotal,
          active: companyTotal - companyLocked,
          locked: companyLocked,
        },
        jobs: {
          total: jobTotal,
          active: jobActive,
          expired: jobExpired,
          removed: jobRemoved,
          boosted: jobBoosted,
        },
        orders: {
          ...orderCounts,
          pendingAmountVnd: Number(pending.amountVnd) || 0,
        },
        revenue: {
          totalVnd: Number(paid.amountVnd) || 0,
          totalOrders: Number(paid.count) || 0,
          totalCredits: Number(paid.credits) || 0,
          todayVnd: Number(today.amountVnd) || 0,
          todayOrders: Number(today.count) || 0,
          monthVnd: Number(month.amountVnd) || 0,
          monthOrders: Number(month.count) || 0,
          byPack: revenueByPackAgg.map((row) => ({
            packId: row._id,
            packName: row.packName || row._id,
            orders: Number(row.count) || 0,
            amountVnd: Number(row.amountVnd) || 0,
            credits: Number(row.credits) || 0,
          })),
          byDay: revenueByDay,
        },
        credits: {
          walletBalanceTotal: Number(wallets.balance) || 0,
          wallets: Number(wallets.wallets) || 0,
          topupTotal: creditsByType.topup || 0,
          spentOnJobs,
          spentOnBoost,
          spentTotal: spentOnJobs + spentOnBoost,
          boostRefundTotal: creditsByType.boost_refund || 0,
          adminRefundTotal: creditsByType.admin_refund || 0,
          refundTotal: refunded,
          byType: creditsByType,
        },
        topCompanies: topCompaniesAgg.map((row) => ({
          companyId: `${row._id}`,
          companyName: sanitizePlainText(topCompanies.get(`${row._id}`)?.companyName || "", 200),
          companyEmail: topCompanies.get(`${row._id}`)?.email || "",
          amountVnd: Number(row.amountVnd) || 0,
          credits: Number(row.credits) || 0,
          orders: Number(row.orders) || 0,
        })),
        generatedAt: now,
      },
      recentOrders: recentOrders.map((item) =>
        toAdminOrderDto(item, recentOrderCompanies.get(`${item.companyId}`))
      ),
      recentTransactions: recentTransactions.map((item) =>
        toAdminTransactionDto(item, recentTxCompanies.get(`${item.companyId}`))
      ),
    });
  } catch (error) {
    console.error("[admin-dashboard]", error.message);
    res.json({ code: "error", message: "Không thể lấy số liệu dashboard. Vui lòng thử lại!" });
  }
};

/* ------------------------------------------------------------------ */
/* Quản lý tài khoản ứng viên                                           */
/* ------------------------------------------------------------------ */

/** [GET] /admin/users */
export const listUsers = async (req, res) => {
  try {
    const q = req.query || {};
    const { page, limitItems } = parsePagination(q);
    const keyword = escapeSearch(q.keyword);
    const status = `${q.status ?? ""}`.trim();

    const filter = {};
    if (keyword) {
      filter.$or = [{ fullName: keyword }, { email: keyword }, { phone: keyword }];
    }
    if (status === "active") filter.isActive = { $ne: false };
    else if (status === "locked") filter.isActive = false;
    else if (status && status !== "all") {
      res.json({ code: "error", message: "Trạng thái tài khoản không hợp lệ!" });
      return;
    }

    const [totalRecord, lockedTotal] = await Promise.all([
      AccountUser.countDocuments(filter),
      AccountUser.countDocuments({ isActive: false }),
    ]);
    const { page: safePage, skip, totalPage } = readPaginationMeta(page, limitItems, totalRecord);
    const users = await AccountUser.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    res.json({
      code: "success",
      message: "Thành công!",
      users: users.map(toUserDto),
      lockedTotal,
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[admin-users]", error.message);
    res.json({ code: "error", message: "Không thể lấy danh sách ứng viên. Vui lòng thử lại!" });
  }
};

/** [GET] /admin/users/:id */
export const getUser = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã tài khoản không hợp lệ!" });
      return;
    }
    const user = await AccountUser.findById(id).lean();
    if (!user) {
      res.json({ code: "error", message: "Không tìm thấy tài khoản ứng viên!" });
      return;
    }
    res.json({ code: "success", message: "Thành công!", user: toUserDto(user) });
  } catch (error) {
    console.error("[admin-user-detail]", error.message);
    res.json({ code: "error", message: "Không thể lấy chi tiết tài khoản. Vui lòng thử lại!" });
  }
};

/** [PATCH] /admin/users/:id/lock — khoá tài khoản + thu hồi mọi phiên đang mở. */
export const lockUser = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã tài khoản không hợp lệ!" });
      return;
    }
    const reason = sanitizePlainText(req.body?.reason || "", 300).trim() || "Vi phạm quy định";
    const now = new Date();

    const user = await AccountUser.findOneAndUpdate(
      { _id: id, isActive: { $ne: false } },
      {
        $set: {
          isActive: false,
          lockedAt: now,
          lockedReason: reason,
          lockedBy: `${req.account.email}`,
        },
        $inc: { tokenVersion: 1 },
      },
      { new: true }
    ).lean();

    if (!user) {
      const existing = await AccountUser.findById(id).lean();
      res.json({
        code: "error",
        message: existing
          ? "Tài khoản này đã bị khoá trước đó!"
          : "Không tìm thấy tài khoản ứng viên!",
      });
      return;
    }

    await writeAdminAudit({
      admin: req.account,
      action: "user.lock",
      targetType: "user",
      targetId: id,
      description: `Khoá tài khoản ứng viên ${user.email}: ${reason}`,
      metadata: { email: user.email, reason },
    });

    res.json({ code: "success", message: "Đã khoá tài khoản ứng viên!", user: toUserDto(user) });
  } catch (error) {
    console.error("[admin-user-lock]", error.message);
    res.json({ code: "error", message: "Không thể khoá tài khoản. Vui lòng thử lại!" });
  }
};

/** [PATCH] /admin/users/:id/unlock */
export const unlockUser = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã tài khoản không hợp lệ!" });
      return;
    }

    const user = await AccountUser.findOneAndUpdate(
      { _id: id, isActive: false },
      {
        $set: {
          isActive: true,
          lockedAt: null,
          lockedReason: "",
          lockedBy: "",
          loginAttempts: 0,
          lockUntil: null,
        },
      },
      { new: true }
    ).lean();

    if (!user) {
      const existing = await AccountUser.findById(id).lean();
      res.json({
        code: "error",
        message: existing
          ? "Tài khoản này đang hoạt động, không bị khoá!"
          : "Không tìm thấy tài khoản ứng viên!",
      });
      return;
    }

    await writeAdminAudit({
      admin: req.account,
      action: "user.unlock",
      targetType: "user",
      targetId: id,
      description: `Mở khoá tài khoản ứng viên ${user.email}`,
      metadata: { email: user.email },
    });

    res.json({ code: "success", message: "Đã mở khoá tài khoản ứng viên!", user: toUserDto(user) });
  } catch (error) {
    console.error("[admin-user-unlock]", error.message);
    res.json({ code: "error", message: "Không thể mở khoá tài khoản. Vui lòng thử lại!" });
  }
};

/* ------------------------------------------------------------------ */
/* Quản lý tài khoản nhà tuyển dụng                                     */
/* ------------------------------------------------------------------ */

/** [GET] /admin/companies */
export const listCompanies = async (req, res) => {
  try {
    const q = req.query || {};
    const { page, limitItems } = parsePagination(q);
    const keyword = escapeSearch(q.keyword);
    const status = `${q.status ?? ""}`.trim();

    const filter = {};
    if (keyword) {
      filter.$or = [
        { companyName: keyword },
        { email: keyword },
        { phone: keyword },
        { city: keyword },
      ];
    }
    if (status === "active") filter.isActive = { $ne: false };
    else if (status === "locked") filter.isActive = false;
    else if (status && status !== "all") {
      res.json({ code: "error", message: "Trạng thái tài khoản không hợp lệ!" });
      return;
    }

    const [totalRecord, lockedTotal] = await Promise.all([
      AccountCompany.countDocuments(filter),
      AccountCompany.countDocuments({ isActive: false }),
    ]);
    const { page: safePage, skip, totalPage } = readPaginationMeta(page, limitItems, totalRecord);
    const companies = await AccountCompany.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    const ids = companies.map((item) => `${item._id}`);
    const [wallets, jobCounts] = await Promise.all([
      CreditWallet.find({ companyId: { $in: ids } }).lean(),
      Job.aggregate([
        { $match: { companyId: { $in: ids } } },
        {
          $group: {
            _id: "$companyId",
            total: { $sum: 1 },
            removed: { $sum: { $cond: [{ $eq: ["$status", "removed"] }, 1, 0] } },
          },
        },
      ]),
    ]);
    const walletMap = new Map(wallets.map((item) => [`${item.companyId}`, Number(item.balance) || 0]));
    const jobMap = new Map(jobCounts.map((item) => [`${item._id}`, item]));

    res.json({
      code: "success",
      message: "Thành công!",
      companies: companies.map((item) => {
        const jobs = jobMap.get(`${item._id}`);
        return toCompanyDto(item, {
          walletBalance: walletMap.get(`${item._id}`) || 0,
          jobCount: Number(jobs?.total) || 0,
          removedJobCount: Number(jobs?.removed) || 0,
        });
      }),
      lockedTotal,
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[admin-companies]", error.message);
    res.json({ code: "error", message: "Không thể lấy danh sách nhà tuyển dụng. Vui lòng thử lại!" });
  }
};

/** [GET] /admin/companies/:id */
export const getCompany = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
      return;
    }
    const company = await AccountCompany.findById(id).lean();
    if (!company) {
      res.json({ code: "error", message: "Không tìm thấy tài khoản nhà tuyển dụng!" });
      return;
    }

    const [balance, jobAgg, paidAgg, recentTransactions] = await Promise.all([
      getWalletBalance(`${company._id}`),
      Job.aggregate([
        { $match: { companyId: `${company._id}` } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            removed: { $sum: { $cond: [{ $eq: ["$status", "removed"] }, 1, 0] } },
          },
        },
      ]),
      TopupOrder.aggregate([
        { $match: { companyId: `${company._id}`, status: "paid" } },
        {
          $group: {
            _id: null,
            orders: { $sum: 1 },
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
          },
        },
      ]),
      CreditTransaction.find({ companyId: `${company._id}` })
        .sort({ createdAt: -1, _id: -1 })
        .limit(10)
        .lean(),
    ]);

    const jobStats = jobAgg[0] || { total: 0, removed: 0 };
    const paid = paidAgg[0] || { orders: 0, amountVnd: 0, credits: 0 };

    res.json({
      code: "success",
      message: "Thành công!",
      company: toCompanyDto(company, {
        walletBalance: balance,
        jobCount: Number(jobStats.total) || 0,
        removedJobCount: Number(jobStats.removed) || 0,
        paidOrders: Number(paid.orders) || 0,
        paidAmountVnd: Number(paid.amountVnd) || 0,
        paidCredits: Number(paid.credits) || 0,
      }),
      recentTransactions: recentTransactions.map((item) => toAdminTransactionDto(item, company)),
    });
  } catch (error) {
    console.error("[admin-company-detail]", error.message);
    res.json({ code: "error", message: "Không thể lấy chi tiết nhà tuyển dụng. Vui lòng thử lại!" });
  }
};

/** [PATCH] /admin/companies/:id/lock */
export const lockCompany = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
      return;
    }
    const reason = sanitizePlainText(req.body?.reason || "", 300).trim() || "Vi phạm quy định";
    const now = new Date();

    const company = await AccountCompany.findOneAndUpdate(
      { _id: id, isActive: { $ne: false } },
      {
        $set: {
          isActive: false,
          lockedAt: now,
          lockedReason: reason,
          lockedBy: `${req.account.email}`,
        },
        $inc: { tokenVersion: 1 },
      },
      { new: true }
    ).lean();

    if (!company) {
      const existing = await AccountCompany.findById(id).lean();
      res.json({
        code: "error",
        message: existing
          ? "Tài khoản này đã bị khoá trước đó!"
          : "Không tìm thấy tài khoản nhà tuyển dụng!",
      });
      return;
    }

    await writeAdminAudit({
      admin: req.account,
      action: "company.lock",
      targetType: "company",
      targetId: id,
      description: `Khoá tài khoản nhà tuyển dụng ${company.email}: ${reason}`,
      metadata: { email: company.email, reason },
    });

    const balance = await getWalletBalance(id);
    res.json({
      code: "success",
      message: "Đã khoá tài khoản nhà tuyển dụng!",
      company: toCompanyDto(company, { walletBalance: balance }),
    });
  } catch (error) {
    console.error("[admin-company-lock]", error.message);
    res.json({ code: "error", message: "Không thể khoá tài khoản. Vui lòng thử lại!" });
  }
};

/** [PATCH] /admin/companies/:id/unlock */
export const unlockCompany = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
      return;
    }

    const company = await AccountCompany.findOneAndUpdate(
      { _id: id, isActive: false },
      {
        $set: {
          isActive: true,
          lockedAt: null,
          lockedReason: "",
          lockedBy: "",
          loginAttempts: 0,
          lockUntil: null,
        },
      },
      { new: true }
    ).lean();

    if (!company) {
      const existing = await AccountCompany.findById(id).lean();
      res.json({
        code: "error",
        message: existing
          ? "Tài khoản này đang hoạt động, không bị khoá!"
          : "Không tìm thấy tài khoản nhà tuyển dụng!",
      });
      return;
    }

    await writeAdminAudit({
      admin: req.account,
      action: "company.unlock",
      targetType: "company",
      targetId: id,
      description: `Mở khoá tài khoản nhà tuyển dụng ${company.email}`,
      metadata: { email: company.email },
    });

    const balance = await getWalletBalance(id);
    res.json({
      code: "success",
      message: "Đã mở khoá tài khoản nhà tuyển dụng!",
      company: toCompanyDto(company, { walletBalance: balance }),
    });
  } catch (error) {
    console.error("[admin-company-unlock]", error.message);
    res.json({ code: "error", message: "Không thể mở khoá tài khoản. Vui lòng thử lại!" });
  }
};

/* ------------------------------------------------------------------ */
/* Kiểm duyệt tin tuyển dụng                                            */
/* ------------------------------------------------------------------ */

/** [GET] /admin/jobs — danh sách tin kèm trạng thái hiệu lực + công ty. */
export const listJobs = async (req, res) => {
  try {
    const q = req.query || {};
    const now = new Date();
    const { page, limitItems } = parsePagination(q);
    const keyword = escapeSearch(q.keyword);
    const status = `${q.status ?? ""}`.trim() || "all";
    const companyId = `${q.companyId ?? ""}`.trim();

    const filter = {};
    const and = [];
    if (companyId) {
      if (!isValidId(companyId)) {
        res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
        return;
      }
      filter.companyId = companyId;
    }

    if (keyword) {
      const matchedCompanies = await AccountCompany.find(
        { $or: [{ companyName: keyword }, { email: keyword }] },
        { _id: 1 }
      ).lean();
      const matchedIds = matchedCompanies.map((item) => `${item._id}`);
      and.push({
        $or: [
          { title: keyword },
          ...(matchedIds.length ? [{ companyId: { $in: matchedIds } }] : []),
        ],
      });
    }

    if (status === "removed") {
      filter.status = "removed";
    } else if (status === "active") {
      filter.status = { $ne: "removed" };
      // `expiresAt: null` khớp cả tin cũ không có trường expiresAt (coi như còn hạn).
      and.push({ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] });
    } else if (status === "expired") {
      filter.status = { $ne: "removed" };
      filter.expiresAt = { $lte: now };
    } else if (status === "boosted") {
      filter.status = { $ne: "removed" };
      filter.boostUntil = { $gt: now };
    } else if (status !== "all") {
      res.json({ code: "error", message: "Trạng thái tin tuyển dụng không hợp lệ!" });
      return;
    }

    if (and.length) filter.$and = and;

    const [totalRecord, removedTotal, boostedTotal] = await Promise.all([
      Job.countDocuments(filter),
      Job.countDocuments({ status: "removed" }),
      Job.countDocuments({ status: { $ne: "removed" }, boostUntil: { $gt: now } }),
    ]);
    const { page: safePage, skip, totalPage } = readPaginationMeta(page, limitItems, totalRecord);
    const jobs = await Job.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    const companies = await fetchCompaniesMap(jobs.map((item) => item.companyId));

    res.json({
      code: "success",
      message: "Thành công!",
      jobs: jobs.map((job) => toJobDto(job, companies.get(`${job.companyId}`), now)),
      removedTotal,
      boostedTotal,
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[admin-jobs]", error.message);
    res.json({ code: "error", message: "Không thể lấy danh sách tin tuyển dụng. Vui lòng thử lại!" });
  }
};

/** [GET] /admin/jobs/:id — chi tiết tin + công ty + giao dịch credit liên quan. */
export const getJob = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã tin tuyển dụng không hợp lệ!" });
      return;
    }
    const job = await Job.findById(id).lean();
    if (!job) {
      res.json({ code: "error", message: "Không tìm thấy tin tuyển dụng!" });
      return;
    }
    const now = new Date();
    const [companies, transactions] = await Promise.all([
      fetchCompaniesMap([job.companyId]),
      CreditTransaction.find({ "meta.jobId": id })
        .sort({ createdAt: -1, _id: -1 })
        .limit(20)
        .lean(),
    ]);
    const company = companies.get(`${job.companyId}`) || null;

    res.json({
      code: "success",
      message: "Thành công!",
      job: {
        ...toJobDto(job, company, now),
        description: sanitizePlainText(job.description || "", 5000),
        images: Array.isArray(job.images) ? job.images : [],
      },
      company: company ? toCompanyDto(company) : null,
      transactions: transactions.map((item) => toAdminTransactionDto(item, company)),
    });
  } catch (error) {
    console.error("[admin-job-detail]", error.message);
    res.json({ code: "error", message: "Không thể lấy chi tiết tin tuyển dụng. Vui lòng thử lại!" });
  }
};

/**
 * [POST] /admin/jobs/:id/remove — gỡ tin do vi phạm.
 * Khác với nhà tuyển dụng tự gỡ: KHÔNG hoàn credit đăng tin lẫn đẩy tin
 * (kể cả gói trả trước còn hạn), dừng ngay mọi khoản trừ đẩy tin hàng ngày.
 */
export const removeJob = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã tin tuyển dụng không hợp lệ!" });
      return;
    }
    const reason = sanitizePlainText(req.body?.reason || "", 300).trim();
    if (reason.length < 3) {
      res.json({ code: "error", message: "Vui lòng nhập lý do gỡ tin (tối thiểu 3 ký tự)!" });
      return;
    }

    const now = new Date();
    const job = await Job.findOneAndUpdate(
      { _id: id, status: { $ne: "removed" } },
      {
        $set: {
          status: "removed",
          removedAt: now,
          removedBy: "admin",
          removalReason: reason,
          moderatedBy: `${req.account.email}`,
          moderatedAt: now,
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
      { new: true }
    ).lean();

    if (!job) {
      const existing = await Job.findById(id).lean();
      res.json({
        code: "error",
        message: existing
          ? "Tin tuyển dụng này đã bị gỡ trước đó!"
          : "Không tìm thấy tin tuyển dụng!",
      });
      return;
    }

    await createNotification({
      companyId: job.companyId,
      type: "job_removed_by_admin",
      title: "Tin tuyển dụng bị gỡ bởi quản trị viên",
      message:
        `Tin "${job.title}" đã bị gỡ khỏi hệ thống do vi phạm quy định. ` +
        `Lý do: ${reason}. Credit đăng tin và đẩy tin đã sử dụng không được hoàn lại.`,
      jobId: id,
      meta: { reason, removedBy: "admin", removedAt: now },
    });

    await writeAdminAudit({
      admin: req.account,
      action: "job.remove",
      targetType: "job",
      targetId: id,
      description: `Gỡ tin "${job.title}" của công ty ${job.companyId}: ${reason}`,
      metadata: { companyId: job.companyId, title: job.title, reason, refunded: 0 },
    });

    const companies = await fetchCompaniesMap([job.companyId]);
    res.json({
      code: "success",
      message: "Đã gỡ tin tuyển dụng! Credit đăng tin và đẩy tin không được hoàn.",
      job: toJobDto(job, companies.get(`${job.companyId}`), now),
    });
  } catch (error) {
    console.error("[admin-job-remove]", error.message);
    res.json({ code: "error", message: "Không thể gỡ tin tuyển dụng. Vui lòng thử lại!" });
  }
};

/** [POST] /admin/jobs/:id/restore — khôi phục tin bị admin gỡ (nếu còn hạn). */
export const restoreJob = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã tin tuyển dụng không hợp lệ!" });
      return;
    }
    const now = new Date();
    const existing = await Job.findById(id).lean();
    if (!existing) {
      res.json({ code: "error", message: "Không tìm thấy tin tuyển dụng!" });
      return;
    }
    if (existing.status !== "removed") {
      res.json({ code: "error", message: "Tin tuyển dụng này đang hiển thị, không cần khôi phục!" });
      return;
    }
    if (existing.removedBy !== "admin") {
      res.json({
        code: "error",
        message: "Tin do nhà tuyển dụng tự gỡ, quản trị viên không thể khôi phục!",
      });
      return;
    }
    if (isJobExpired(existing, now)) {
      res.json({
        code: "error",
        message: "Tin tuyển dụng đã hết hạn đăng, không thể khôi phục. Nhà tuyển dụng cần đăng tin mới!",
      });
      return;
    }

    const job = await Job.findOneAndUpdate(
      { _id: id, status: "removed", removedBy: "admin" },
      {
        $set: {
          status: "active",
          removedAt: null,
          removedBy: "",
          removalReason: "",
          moderatedBy: `${req.account.email}`,
          moderatedAt: now,
          expiryNotifiedAt: null,
        },
      },
      { new: true }
    ).lean();

    if (!job) {
      res.json({ code: "error", message: "Tin tuyển dụng đã thay đổi trạng thái, vui lòng tải lại!" });
      return;
    }

    await createNotification({
      companyId: job.companyId,
      type: "job_restored_by_admin",
      title: "Tin tuyển dụng đã được khôi phục",
      message: `Tin "${job.title}" đã được quản trị viên khôi phục và hiển thị công khai trở lại. Gói đẩy TOP (nếu có) không được khôi phục tự động.`,
      jobId: id,
      meta: { restoredBy: "admin", restoredAt: now },
    });

    await writeAdminAudit({
      admin: req.account,
      action: "job.restore",
      targetType: "job",
      targetId: id,
      description: `Khôi phục tin "${job.title}" của công ty ${job.companyId}`,
      metadata: { companyId: job.companyId, title: job.title },
    });

    const companies = await fetchCompaniesMap([job.companyId]);
    res.json({
      code: "success",
      message: "Đã khôi phục tin tuyển dụng!",
      job: toJobDto(job, companies.get(`${job.companyId}`), now),
    });
  } catch (error) {
    console.error("[admin-job-restore]", error.message);
    res.json({ code: "error", message: "Không thể khôi phục tin tuyển dụng. Vui lòng thử lại!" });
  }
};

/* ------------------------------------------------------------------ */
/* Đơn nạp credit & đối soát VNPay                                      */
/* ------------------------------------------------------------------ */

/** [GET] /admin/orders */
export const listOrders = async (req, res) => {
  try {
    const q = req.query || {};
    const { page, limitItems } = parsePagination(q);
    const status = `${q.status ?? ""}`.trim();
    const reconcileStatus = `${q.reconcileStatus ?? ""}`.trim();
    const keyword = escapeSearch(q.keyword, 120);
    const companyId = `${q.companyId ?? ""}`.trim();
    const from = parseOptionalDate(q.from);
    const to = parseOptionalDate(q.to);

    if (status && status !== "all" && !TOPUP_ORDER_STATUSES.includes(status)) {
      res.json({ code: "error", message: "Trạng thái đơn nạp không hợp lệ!" });
      return;
    }
    if (reconcileStatus && reconcileStatus !== "all" && !TOPUP_RECONCILE_STATUSES.includes(reconcileStatus)) {
      res.json({ code: "error", message: "Trạng thái đối soát không hợp lệ!" });
      return;
    }
    if (companyId && !isValidId(companyId)) {
      res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
      return;
    }

    const filter = {};
    if (companyId) filter.companyId = companyId;
    if (status && status !== "all") filter.status = status;
    if (reconcileStatus && reconcileStatus !== "all") filter.reconcileStatus = reconcileStatus;
    if (from || to) {
      filter.createdAt = {};
      if (from) filter.createdAt.$gte = from;
      if (to) filter.createdAt.$lte = to;
    }
    if (keyword) {
      const matchedCompanies = await AccountCompany.find(
        { $or: [{ companyName: keyword }, { email: keyword }] },
        { _id: 1 }
      ).lean();
      const matchedIds = matchedCompanies.map((item) => `${item._id}`);
      const or = [{ txnRef: keyword }, { vnpTransactionNo: keyword }];
      if (matchedIds.length) or.push({ companyId: { $in: matchedIds } });
      filter.$or = or;
    }

    const [totalRecord, statusAgg, summaryAgg] = await Promise.all([
      TopupOrder.countDocuments(filter),
      TopupOrder.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      TopupOrder.aggregate([
        { $match: { status: "paid" } },
        {
          $group: {
            _id: null,
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);
    const { page: safePage, skip, totalPage } = readPaginationMeta(page, limitItems, totalRecord);
    const orders = await TopupOrder.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    const companies = await fetchCompaniesMap(orders.map((item) => item.companyId));
    const statusCounts = { all: 0, pending: 0, paid: 0, failed: 0, cancelled: 0 };
    for (const row of statusAgg) {
      if (row?._id in statusCounts) statusCounts[row._id] = row.count || 0;
      statusCounts.all += row.count || 0;
    }
    const summary = summaryAgg[0] || { amountVnd: 0, credits: 0, count: 0 };

    res.json({
      code: "success",
      message: "Thành công!",
      orders: orders.map((item) => toAdminOrderDto(item, companies.get(`${item.companyId}`))),
      statusCounts,
      summary: {
        paidOrders: Number(summary.count) || 0,
        paidAmountVnd: Number(summary.amountVnd) || 0,
        paidCredits: Number(summary.credits) || 0,
      },
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[admin-orders]", error.message);
    res.json({ code: "error", message: "Không thể lấy danh sách đơn nạp. Vui lòng thử lại!" });
  }
};

/** [GET] /admin/orders/:id */
export const getOrder = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã đơn nạp không hợp lệ!" });
      return;
    }
    const order = await TopupOrder.findById(id).lean();
    if (!order) {
      res.json({ code: "error", message: "Không tìm thấy đơn nạp credit!" });
      return;
    }
    const [companies, transaction] = await Promise.all([
      fetchCompaniesMap([order.companyId]),
      CreditTransaction.findOne({
        companyId: `${order.companyId}`,
        idempotencyKey: `topup:${order._id}`,
      }).lean(),
    ]);
    const company = companies.get(`${order.companyId}`) || null;

    res.json({
      code: "success",
      message: "Thành công!",
      order: {
        ...toAdminOrderDto(order, company),
        transaction: transaction
          ? {
              id: `${transaction._id}`,
              type: transaction.type,
              amount: transaction.amount,
              balanceAfter: transaction.balanceAfter,
              description: transaction.description,
              createdAt: transaction.createdAt,
            }
          : null,
      },
    });
  } catch (error) {
    console.error("[admin-order-detail]", error.message);
    res.json({ code: "error", message: "Không thể lấy chi tiết đơn nạp. Vui lòng thử lại!" });
  }
};

/** [POST] /admin/orders/:id/reconcile — đối soát một đơn với VNPay QueryDR. */
export const reconcileOrder = async (req, res) => {
  try {
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã đơn nạp không hợp lệ!" });
      return;
    }
    const existing = await TopupOrder.findById(id).lean();
    if (!existing) {
      res.json({ code: "error", message: "Không tìm thấy đơn nạp credit!" });
      return;
    }

    const outcome = await reconcileTopupOrder(id, { ipAddr: getClientIp(req) });
    const fresh = outcome.order || existing;
    const companies = await fetchCompaniesMap([fresh.companyId]);
    const orderDto = toAdminOrderDto(fresh, companies.get(`${fresh.companyId}`));

    await writeAdminAudit({
      admin: req.account,
      action: "order.reconcile",
      targetType: "topup_order",
      targetId: id,
      description: `Đối soát đơn ${fresh.txnRef}: ${outcome.status}`,
      metadata: {
        status: outcome.status,
        credited: Boolean(outcome.credited),
        alreadyPaid: Boolean(outcome.alreadyPaid),
        txnRef: fresh.txnRef,
      },
    });

    if (outcome.status === "paid") {
      res.json({
        code: "success",
        message: outcome.message || "Đã xác nhận thanh toán với VNPay!",
        status: "paid",
        credited: Boolean(outcome.credited),
        alreadyPaid: Boolean(outcome.alreadyPaid),
        order: orderDto,
        balance:
          typeof outcome.balance === "number"
            ? outcome.balance
            : await getWalletBalance(`${fresh.companyId}`),
      });
      return;
    }

    res.json({
      code: "error",
      message: outcome.message || "Chưa thể xác nhận thanh toán với VNPay!",
      status: outcome.status || "query_error",
      order: orderDto,
    });
  } catch (error) {
    console.error("[admin-order-reconcile]", error.message);
    res.json({ code: "error", message: "Không thể đối soát đơn nạp lúc này. Vui lòng thử lại sau!" });
  }
};

/** [POST] /admin/orders/reconcile-pending — đối soát hàng loạt đơn đang chờ. */
export const reconcilePending = async (req, res) => {
  try {
    const limitRaw = parseInt(`${req.body?.limit ?? 20}`, 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 50) : 20;
    const minutesRaw = parseInt(`${req.body?.olderThanMinutes ?? 0}`, 10);
    const olderThanMinutes = Number.isFinite(minutesRaw) && minutesRaw > 0 ? minutesRaw : 0;

    const summary = await reconcilePendingTopupOrders({
      limit,
      olderThanMinutes,
      ipAddr: getClientIp(req),
    });

    await writeAdminAudit({
      admin: req.account,
      action: "order.reconcile_pending",
      targetType: "topup_order",
      targetId: "",
      description:
        `Đối soát ${summary.checked} đơn đang chờ: ${summary.paid} đã thanh toán, ` +
        `${summary.failed} thất bại, ${summary.pending} còn chờ, ${summary.flagged} lệch tiền, ` +
        `${summary.errors} lỗi`,
      metadata: {
        checked: summary.checked,
        paid: summary.paid,
        credited: summary.credited,
        failed: summary.failed,
        pending: summary.pending,
        flagged: summary.flagged,
        errors: summary.errors,
      },
    });

    res.json({
      code: "success",
      message: `Đã kiểm tra ${summary.checked} đơn đang chờ thanh toán.`,
      summary,
    });
  } catch (error) {
    console.error("[admin-orders-reconcile-pending]", error.message);
    res.json({ code: "error", message: "Không thể đối soát hàng loạt lúc này. Vui lòng thử lại sau!" });
  }
};

/* ------------------------------------------------------------------ */
/* Sổ cái credit & hoàn/cấp credit thủ công                              */
/* ------------------------------------------------------------------ */

/** [GET] /admin/credits/transactions — sổ cái toàn hệ thống có bộ lọc. */
export const listCreditTransactions = async (req, res) => {
  try {
    const q = req.query || {};
    const { page, limitItems } = parsePagination(q);
    const type = `${q.type ?? ""}`.trim();
    const direction = `${q.direction ?? ""}`.trim();
    const companyId = `${q.companyId ?? ""}`.trim();
    const keyword = escapeSearch(q.keyword, 120);
    const from = parseOptionalDate(q.from);
    const to = parseOptionalDate(q.to);

    if (type && type !== "all" && !CREDIT_TRANSACTION_TYPES.includes(type)) {
      res.json({ code: "error", message: "Loại giao dịch credit không hợp lệ!" });
      return;
    }
    if (direction && direction !== "all" && !["in", "out"].includes(direction)) {
      res.json({ code: "error", message: "Chiều giao dịch không hợp lệ!" });
      return;
    }

    const filter = {};
    if (type && type !== "all") filter.type = type;
    if (direction && direction !== "all") filter.direction = direction;
    if (companyId) {
      if (!isValidId(companyId)) {
        res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
        return;
      }
      filter.companyId = companyId;
    }
    if (from || to) {
      filter.createdAt = {};
      if (from) filter.createdAt.$gte = from;
      if (to) filter.createdAt.$lte = to;
    }
    if (keyword) {
      const matchedCompanies = await AccountCompany.find(
        { $or: [{ companyName: keyword }, { email: keyword }] },
        { _id: 1 }
      ).lean();
      const matchedIds = matchedCompanies.map((item) => `${item._id}`);
      filter.$or = [
        { description: keyword },
        ...(matchedIds.length ? [{ companyId: { $in: matchedIds } }] : []),
      ];
    }

    const totalRecord = await CreditTransaction.countDocuments(filter);
    const { page: safePage, skip, totalPage } = readPaginationMeta(page, limitItems, totalRecord);
    const transactions = await CreditTransaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();
    const companies = await fetchCompaniesMap(transactions.map((item) => item.companyId));

    res.json({
      code: "success",
      message: "Thành công!",
      transactions: transactions.map((item) =>
        toAdminTransactionDto(item, companies.get(`${item.companyId}`))
      ),
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[admin-credit-transactions]", error.message);
    res.json({ code: "error", message: "Không thể lấy sổ cái credit. Vui lòng thử lại!" });
  }
};

/**
 * [POST] /admin/credits/refund — cộng credit thủ công cho công ty.
 * Body: { companyId, credits, reason, idempotencyKey? }
 * - Ghi sổ cái type `admin_refund`, idempotent theo `idempotencyKey`.
 * - Gửi thông báo in-app cho công ty, ghi audit log.
 */
export const refundCredits = async (req, res) => {
  try {
    const companyId = `${req.body?.companyId ?? ""}`.trim();
    const credits = Number(req.body?.credits);
    const reason = sanitizePlainText(req.body?.reason || "", 300).trim();
    const rawKey = `${req.body?.idempotencyKey ?? ""}`.trim();

    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Mã công ty không hợp lệ!" });
      return;
    }
    if (!Number.isInteger(credits) || credits <= 0) {
      res.json({ code: "error", message: "Số credit cần cộng phải là số nguyên dương!" });
      return;
    }
    if (credits > 100000) {
      res.json({ code: "error", message: "Số credit cộng thủ công tối đa 100.000 credit mỗi lần!" });
      return;
    }
    if (reason.length < 3) {
      res.json({ code: "error", message: "Vui lòng nhập lý do cộng credit (tối thiểu 3 ký tự)!" });
      return;
    }
    if (rawKey && !/^[A-Za-z0-9_-]{1,80}$/.test(rawKey)) {
      res.json({ code: "error", message: "Mã chống trùng không hợp lệ!" });
      return;
    }

    const company = await AccountCompany.findById(companyId).lean();
    if (!company) {
      res.json({ code: "error", message: "Không tìm thấy tài khoản nhà tuyển dụng!" });
      return;
    }

    const requestKey = rawKey || new mongoose.Types.ObjectId().toString();
    const idempotencyKey = `admin_refund:${req.account.id}:${requestKey}`;
    const adminEmail = `${req.account.email}`;

    const result = await creditCredits({
      companyId,
      credits,
      type: "admin_refund",
      description: `Quản trị viên cộng ${credits} credit: ${reason}`,
      idempotencyKey,
      meta: {
        adminId: `${req.account.id}`,
        adminEmail,
        reason,
        requestKey,
      },
    });

    if (result.duplicate) {
      res.json({
        code: "success",
        message: "Yêu cầu cộng credit này đã được xử lý trước đó.",
        duplicate: true,
        balance: result.balance,
        transaction: toAdminTransactionDto(result.transaction || {}, company),
      });
      return;
    }

    await createNotification({
      companyId,
      type: "admin_refund",
      title: "Credit đã được cộng bởi quản trị viên",
      message:
        `Quản trị viên đã cộng ${credits} credit vào ví của bạn. Lý do: ${reason}. ` +
        `Số dư hiện tại: ${result.balance} credit.`,
      meta: { credits, reason, transactionId: `${result.transaction?._id || ""}` },
    });

    await writeAdminAudit({
      admin: req.account,
      action: "credits.refund",
      targetType: "company",
      targetId: companyId,
      description: `Cộng ${credits} credit cho ${company.companyName || company.email}: ${reason}`,
      metadata: {
        credits,
        reason,
        balanceAfter: result.balance,
        transactionId: `${result.transaction?._id || ""}`,
        idempotencyKey,
      },
    });

    res.json({
      code: "success",
      message: `Đã cộng ${credits} credit vào ví ${company.companyName || company.email}!`,
      duplicate: false,
      balance: result.balance,
      transaction: toAdminTransactionDto(result.transaction || {}, company),
    });
  } catch (error) {
    console.error("[admin-credit-refund]", error.message);
    res.json({ code: "error", message: "Không thể cộng credit thủ công. Vui lòng thử lại!" });
  }
};

/* ------------------------------------------------------------------ */
/* Nhật ký thao tác quản trị                                             */
/* ------------------------------------------------------------------ */

/** [GET] /admin/audit-logs */
export const listAuditLogs = async (req, res) => {
  try {
    const q = req.query || {};
    const { page, limitItems } = parsePagination(q);
    const action = `${q.action ?? ""}`.trim();
    const targetType = `${q.targetType ?? ""}`.trim();
    const adminId = `${q.adminId ?? ""}`.trim();

    const filter = {};
    if (action) filter.action = action;
    if (targetType) filter.targetType = targetType;
    if (adminId) {
      if (!isValidId(adminId)) {
        res.json({ code: "error", message: "Mã quản trị viên không hợp lệ!" });
        return;
      }
      filter.adminId = adminId;
    }

    const totalRecord = await AdminAuditLog.countDocuments(filter);
    const { page: safePage, skip, totalPage } = readPaginationMeta(page, limitItems, totalRecord);
    const logs = await AdminAuditLog.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    res.json({
      code: "success",
      message: "Thành công!",
      logs: logs.map(toAuditDto),
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[admin-audit-logs]", error.message);
    res.json({ code: "error", message: "Không thể lấy nhật ký thao tác. Vui lòng thử lại!" });
  }
};
