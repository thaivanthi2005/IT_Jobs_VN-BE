import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import AccountAdmin from "../model/account-admin.model.js";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import Job from "../model/job.model.js";
import TopupOrder from "../model/topup-order.model.js";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import Notification from "../model/notification.model.js";
import AdminAuditLog from "../model/admin-audit-log.model.js";
import { ADMIN_PERMISSIONS as P } from "../config/admin.js";
import {
  verifyTokenAdmin,
  verifyTokenUser,
  requirePermission,
} from "../middleware/auth.middleware.js";
import { signSessionToken } from "../helper/session.helper.js";
import { completeTopupOrder } from "../service/credit.service.js";
import * as adminController from "../controller/admin.controller.js";
import * as authController from "../controller/auth.controller.js";
import * as userController from "../controller/user.controller.js";

/**
 * Test tích hợp khu vực quản trị trên MongoDB thật.
 * Chỉ chạy khi có TEST_MONGO_URI:
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27024/itjobs_admin_test npm run test:admin:integration
 */
const MONGO_URI = process.env.TEST_MONGO_URI;
const skip = MONGO_URI ? false : "Thiếu TEST_MONGO_URI — bỏ qua test tích hợp.";

const ADMIN_PASSWORD = "Admin@12345";
const VNP_SECRET = "test-vnpay-secret-0123456789abcdef";
const RESPONSE_FIELDS = [
  "vnp_ResponseId",
  "vnp_Command",
  "vnp_ResponseCode",
  "vnp_Message",
  "vnp_TmnCode",
  "vnp_TxnRef",
  "vnp_Amount",
  "vnp_BankCode",
  "vnp_PayDate",
  "vnp_TransactionNo",
  "vnp_TransactionType",
  "vnp_TransactionStatus",
  "vnp_OrderInfo",
  "vnp_PromotionCode",
  "vnp_PromotionAmount",
];

let seq = 0;

const makeRes = () => ({
  statusCode: 200,
  body: null,
  headers: {},
  cookies: [],
  clearedCookies: [],
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
  set(key, value) {
    this.headers[key] = value;
    return this;
  },
  cookie(name, value, options) {
    this.cookies.push({ name, value, options });
    return this;
  },
  clearCookie(name, options) {
    this.clearedCookies.push({ name, options });
    return this;
  },
  redirect(code, url) {
    this.statusCode = code;
    this.redirectTo = url;
    return this;
  },
});

const call = async (handler, req = {}) => {
  const res = makeRes();
  await handler(req, res);
  return res;
};

const runMiddleware = async (middleware, req = {}) => {
  const res = makeRes();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  return { res, nextCalled };
};

const authReq = (account, extra = {}) => ({
  account: { id: `${account._id}`, email: account.email, role: account.role || "admin", ...account },
  headers: {},
  body: {},
  query: {},
  params: {},
  ip: "127.0.0.1",
  ...extra,
});

const newCompany = async (name = "Công ty Test", email) => {
  seq += 1;
  return AccountCompany.create({
    companyName: name,
    email: email || `company${seq}@example.com`,
    password: await bcrypt.hash("Company@123", 10),
  });
};

const newAdmin = async ({ email, role = "super_admin", isActive = true } = {}) => {
  seq += 1;
  return AccountAdmin.create({
    fullName: "Quản trị test",
    email: email || `admin${seq}@itjobs.vn`,
    password: await bcrypt.hash(ADMIN_PASSWORD, 10),
    role,
    isActive,
  });
};

const createOrder = async (companyId, overrides = {}) => {
  const _id = new mongoose.Types.ObjectId();
  seq += 1;
  return TopupOrder.create({
    _id,
    companyId: `${companyId}`,
    packId: "pack_199",
    packName: "Gói Chuyên Nghiệp",
    credits: 220,
    amountVnd: 199000,
    status: "pending",
    txnRef: _id.toString(),
    vnpCreateDate: "20260601100000",
    expiresAt: new Date(Date.now() + 30 * 60 * 1000),
    ...overrides,
  });
};

const makeQueryResponse = (order, overrides = {}) => {
  seq += 1;
  const data = {
    vnp_ResponseId: `RESP${seq}`,
    vnp_Command: "querydr",
    vnp_ResponseCode: "00",
    vnp_Message: "QueryDR Success",
    vnp_TmnCode: "TESTCODE",
    vnp_TxnRef: order.txnRef,
    vnp_Amount: `${Math.round(Number(order.amountVnd) * 100)}`,
    vnp_BankCode: "NCB",
    vnp_PayDate: "20260601100000",
    vnp_TransactionNo: `1400${seq}`,
    vnp_TransactionType: "01",
    vnp_TransactionStatus: "00",
    vnp_OrderInfo: "Nap credit",
    vnp_PromotionCode: "",
    vnp_PromotionAmount: "",
    ...overrides,
  };
  const signData = RESPONSE_FIELDS.map((field) => `${data[field] ?? ""}`).join("|");
  data.vnp_SecureHash = crypto
    .createHmac("sha512", VNP_SECRET)
    .update(Buffer.from(signData, "utf-8"))
    .digest("hex");
  return data;
};

const withVnpayEnv = async (fn) => {
  const keys = ["VNP_TMN_CODE", "VNP_HASH_SECRET", "VNP_URL", "VNP_QUERY_URL"];
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  process.env.VNP_TMN_CODE = "TESTCODE";
  process.env.VNP_HASH_SECRET = VNP_SECRET;
  process.env.VNP_URL = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";
  delete process.env.VNP_QUERY_URL;
  try {
    return await fn();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
};

const withGlobalFetch = async (impl, fn) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
};

before(async () => {
  if (!MONGO_URI) return;
  if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = "test-jwt-secret-admin-0123456789abcdef";
  }
  await mongoose.connect(MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  await Promise.all([
    AccountAdmin.init(),
    AccountUser.init(),
    AccountCompany.init(),
    Job.init(),
    TopupOrder.init(),
    CreditWallet.init(),
    CreditTransaction.init(),
    Notification.init(),
    AdminAuditLog.init(),
  ]);
});

after(async () => {
  if (!MONGO_URI) return;
  await mongoose.disconnect();
});

test("đăng nhập quản trị, xác thực token admin và phân quyền RBAC ở middleware", { skip }, async () => {
  const admin = await newAdmin({ email: "root@itjobs.vn", role: "super_admin" });
  const moderator = await newAdmin({ role: "moderator" });
  const accountant = await newAdmin({ role: "accountant" });
  const company = await newCompany("Công ty Token");
  const user = await AccountUser.create({
    fullName: "Ứng viên Token",
    email: "candidate@example.com",
    password: await bcrypt.hash("User@12345", 10),
  });

  // Sai mật khẩu -> không phát cookie phiên
  const wrong = await call(adminController.loginPost, {
    body: { email: "root@itjobs.vn", password: "sai-mat-khau" },
    headers: {},
  });
  assert.equal(wrong.body.code, "error");
  assert.equal(wrong.cookies.length, 0);

  // Đúng mật khẩu (email viết hoa vẫn đăng nhập được) -> phát JWT role admin
  const ok = await call(adminController.loginPost, {
    body: { email: "ROOT@ITJOBS.VN", password: ADMIN_PASSWORD },
    headers: {},
  });
  assert.equal(ok.body.code, "success");
  assert.equal(ok.body.infoAdmin.email, "root@itjobs.vn");
  assert.equal(ok.body.infoAdmin.role, "super_admin");
  assert.ok(ok.body.infoAdmin.permissions.includes(P.CREDITS_REFUND));
  assert.equal(ok.cookies.length, 1);
  assert.equal(ok.cookies[0].name, "token");
  const token = ok.cookies[0].value;
  const decoded = jwt.verify(token, process.env.JWT_SECRET);
  assert.equal(decoded.role, "admin");
  assert.equal(decoded.adminRole, "super_admin");

  // Middleware chấp nhận token admin
  const reqAdmin = { cookies: { token }, headers: {} };
  const accepted = await runMiddleware(verifyTokenAdmin, reqAdmin);
  assert.equal(accepted.nextCalled, true);
  assert.equal(`${accepted.res.body || ""}`.includes("TOKEN"), false);
  assert.equal(`${reqAdmin.account._id}`, `${admin._id}`);

  // Token công ty / ứng viên KHÔNG gọi được API admin
  const companyToken = signSessionToken(company, "company");
  const userToken = signSessionToken(user, "user");
  const rejectCompany = await runMiddleware(verifyTokenAdmin, { cookies: { token: companyToken }, headers: {} });
  assert.equal(rejectCompany.nextCalled, false);
  assert.equal(rejectCompany.res.statusCode, 401);
  const rejectUser = await runMiddleware(verifyTokenAdmin, { cookies: { token: userToken }, headers: {} });
  assert.equal(rejectUser.nextCalled, false);
  assert.equal(rejectUser.res.statusCode, 401);

  // Token admin cũng KHÔNG gọi được API ứng viên
  const crossRole = await runMiddleware(verifyTokenUser, { cookies: { token }, headers: {} });
  assert.equal(crossRole.nextCalled, false);
  assert.equal(crossRole.res.body.code, "error");
  assert.equal(crossRole.res.clearedCookies.length > 0, true);

  // /admin/me trả đúng thông tin
  const me = await call(adminController.getMe, { account: reqAdmin.account, headers: {} });
  assert.equal(me.body.code, "success");
  assert.equal(me.body.infoAdmin.role, "super_admin");

  // Khoá tài khoản admin -> token bị từ chối 403
  await AccountAdmin.updateOne({ _id: admin._id }, { $set: { isActive: false } });
  const lockedAdmin = await runMiddleware(verifyTokenAdmin, { cookies: { token }, headers: {} });
  assert.equal(lockedAdmin.nextCalled, false);
  assert.equal(lockedAdmin.res.statusCode, 403);
  await AccountAdmin.updateOne({ _id: admin._id }, { $set: { isActive: true } });

  // Tăng tokenVersion (đổi mật khẩu / thu hồi phiên) -> token cũ bị từ chối 401
  await AccountAdmin.updateOne({ _id: admin._id }, { $inc: { tokenVersion: 1 } });
  const revoked = await runMiddleware(verifyTokenAdmin, { cookies: { token }, headers: {} });
  assert.equal(revoked.nextCalled, false);
  assert.equal(revoked.res.statusCode, 401);

  // RBAC: moderator chỉ được kiểm duyệt tin, không được hoàn credit / khoá tài khoản
  const modAccount = { _id: moderator._id, email: moderator.email, role: moderator.role };
  const modJob = await runMiddleware(requirePermission(P.JOBS_MODERATE), { account: modAccount });
  assert.equal(modJob.nextCalled, true);
  const modRefund = await runMiddleware(requirePermission(P.CREDITS_REFUND), { account: modAccount });
  assert.equal(modRefund.nextCalled, false);
  assert.equal(modRefund.res.statusCode, 403);
  const modLock = await runMiddleware(requirePermission(P.ACCOUNTS_MANAGE), { account: modAccount });
  assert.equal(modLock.nextCalled, false);
  assert.equal(modLock.res.statusCode, 403);
  const modAudit = await runMiddleware(requirePermission(P.AUDIT_READ), { account: modAccount });
  assert.equal(modAudit.nextCalled, false);

  // accountant được đối soát + hoàn credit nhưng không được gỡ tin
  const accAccount = { _id: accountant._id, email: accountant.email, role: accountant.role };
  const accRefund = await runMiddleware(requirePermission(P.CREDITS_REFUND), { account: accAccount });
  assert.equal(accRefund.nextCalled, true);
  const accReconcile = await runMiddleware(requirePermission(P.ORDERS_RECONCILE), { account: accAccount });
  assert.equal(accReconcile.nextCalled, true);
  const accJob = await runMiddleware(requirePermission(P.JOBS_MODERATE), { account: accAccount });
  assert.equal(accJob.nextCalled, false);
  assert.equal(accJob.res.statusCode, 403);
});

test("quản trị khoá / mở khoá tài khoản ứng viên và nhà tuyển dụng", { skip }, async () => {
  const admin = await newAdmin();
  const root = authReq(admin);
  const user = await AccountUser.create({
    fullName: "Ứng viên bị khoá",
    email: "locked-candidate@example.com",
    phone: "0900000000",
    password: await bcrypt.hash("User@12345", 10),
  });
  const company = await newCompany("Công ty Bị Khoá", "locked-company@example.com");

  const userTokenBefore = signSessionToken(user, "user");
  const checkBefore = await call(authController.check, {
    cookies: { token: userTokenBefore },
    headers: {},
  });
  assert.equal(checkBefore.body.code, "success");
  assert.equal(checkBefore.body.infoUser.email, user.email);

  const lockUserRes = await call(adminController.lockUser, {
    ...root,
    params: { id: `${user._id}` },
    body: { reason: "Spam tin nhắn" },
  });
  assert.equal(lockUserRes.body.code, "success");
  assert.equal(lockUserRes.body.user.locked, true);
  assert.equal(lockUserRes.body.user.lockedReason, "Spam tin nhắn");
  assert.equal(lockUserRes.body.user.lockedBy, admin.email);

  const lockedUser = await AccountUser.findById(user._id).lean();
  assert.equal(lockedUser.isActive, false);
  assert.equal(lockedUser.tokenVersion, 1);
  assert.ok(lockedUser.lockedAt instanceof Date);

  // Phiên cũ bị thu hồi + không thể đăng nhập lại
  const checkAfter = await call(authController.check, {
    cookies: { token: userTokenBefore },
    headers: {},
  });
  assert.equal(checkAfter.body.code, "error");
  const loginBlocked = await call(userController.loginPost, {
    body: { email: user.email, password: "User@12345" },
    headers: {},
  });
  assert.equal(loginBlocked.body.code, "error");
  assert.match(loginBlocked.body.message, /bị khoá/);

  // Khoá lần 2 báo lỗi
  const lockAgain = await call(adminController.lockUser, {
    ...root,
    params: { id: `${user._id}` },
    body: {},
  });
  assert.equal(lockAgain.body.code, "error");

  // Mở khoá -> hoạt động lại, xoá bộ đếm đăng nhập
  const unlockRes = await call(adminController.unlockUser, {
    ...root,
    params: { id: `${user._id}` },
    body: {},
  });
  assert.equal(unlockRes.body.code, "success");
  assert.equal(unlockRes.body.user.isActive, true);
  assert.equal(unlockRes.body.user.lockedAt, null);
  const unlockedUser = await AccountUser.findById(user._id).lean();
  assert.equal(unlockedUser.loginAttempts, 0);
  assert.equal(unlockedUser.lockUntil, null);
  const unlockAgain = await call(adminController.unlockUser, {
    ...root,
    params: { id: `${user._id}` },
  });
  assert.equal(unlockAgain.body.code, "error");

  // Công ty: khoá + mở khoá
  const lockCompanyRes = await call(adminController.lockCompany, {
    ...root,
    params: { id: `${company._id}` },
    body: { reason: "Vi phạm điều khoản" },
  });
  assert.equal(lockCompanyRes.body.code, "success");
  assert.equal(lockCompanyRes.body.company.locked, true);
  const lockedCompany = await AccountCompany.findById(company._id).lean();
  assert.equal(lockedCompany.isActive, false);
  assert.equal(lockedCompany.tokenVersion, 1);
  const unlockCompanyRes = await call(adminController.unlockCompany, {
    ...root,
    params: { id: `${company._id}` },
    body: {},
  });
  assert.equal(unlockCompanyRes.body.code, "success");
  assert.equal(unlockCompanyRes.body.company.isActive, true);
  assert.equal(unlockCompanyRes.body.company.lockedReason, "");

  // Mã không hợp lệ / không tồn tại
  const badId = await call(adminController.lockUser, { ...root, params: { id: "bad-id" }, body: {} });
  assert.equal(badId.body.code, "error");
  const missing = await call(adminController.lockCompany, {
    ...root,
    params: { id: `${new mongoose.Types.ObjectId()}` },
    body: {},
  });
  assert.equal(missing.body.code, "error");

  // Danh sách + tìm kiếm + thống kê ví / tin
  await CreditWallet.create({ companyId: `${company._id}`, balance: 150 });
  await Job.create({
    companyId: `${company._id}`,
    title: "React Developer",
    expiresAt: new Date(Date.now() + 86400000),
  });
  const listUsersRes = await call(adminController.listUsers, {
    ...root,
    query: { keyword: "locked-candidate", limitItems: "10" },
  });
  assert.equal(listUsersRes.body.code, "success");
  assert.equal(listUsersRes.body.totalRecord, 1);
  assert.equal(listUsersRes.body.users[0].email, "locked-candidate@example.com");
  assert.equal(listUsersRes.body.users[0].password, undefined);

  const listCompaniesRes = await call(adminController.listCompanies, {
    ...root,
    query: { keyword: "Bị Khoá", limitItems: "10" },
  });
  assert.equal(listCompaniesRes.body.code, "success");
  assert.equal(listCompaniesRes.body.totalRecord, 1);
  assert.equal(listCompaniesRes.body.companies[0].walletBalance, 150);
  assert.equal(listCompaniesRes.body.companies[0].jobCount, 1);
  assert.equal(listCompaniesRes.body.companies[0].password, undefined);

  const detailCompany = await call(adminController.getCompany, {
    ...root,
    params: { id: `${company._id}` },
  });
  assert.equal(detailCompany.body.code, "success");
  assert.equal(detailCompany.body.company.walletBalance, 150);
  assert.equal(detailCompany.body.company.jobCount, 1);
  const detailUser = await call(adminController.getUser, {
    ...root,
    params: { id: `${user._id}` },
  });
  assert.equal(detailUser.body.code, "success");
  assert.equal(detailUser.body.user.email, user.email);

  const auditCount = await AdminAuditLog.countDocuments({
    action: { $in: ["user.lock", "user.unlock", "company.lock", "company.unlock"] },
  });
  assert.equal(auditCount >= 4, true);
});

test("admin gỡ tin vi phạm: không hoàn credit, dừng boost, thông báo + audit; khôi phục tin", { skip }, async () => {
  const admin = await newAdmin();
  const root = authReq(admin);
  const company = await newCompany("Công ty Vi Phạm");
  const now = Date.now();
  const job = await Job.create({
    companyId: `${company._id}`,
    title: "Tin vi phạm <script>alert(1)</script>",
    description: "Mô tả",
    expiresAt: new Date(now + 10 * 86400000),
    status: "active",
    postingCredits: 49,
    durationDays: 30,
    boostMode: "prepaid",
    boostPackageDays: 30,
    boostCreditsPaid: 249,
    boostStartedAt: new Date(now - 2 * 86400000),
    boostUntil: new Date(now + 28 * 86400000),
    autoRenewBoost: false,
  });
  await CreditWallet.create({ companyId: `${company._id}`, balance: 500 });

  // Thiếu lý do -> từ chối
  const noReason = await call(adminController.removeJob, {
    ...root,
    params: { id: `${job._id}` },
    body: { reason: "x" },
  });
  assert.equal(noReason.body.code, "error");

  const removed = await call(adminController.removeJob, {
    ...root,
    params: { id: `${job._id}` },
    body: { reason: "Nội dung lừa đảo" },
  });
  assert.equal(removed.body.code, "success");
  assert.equal(removed.body.job.status, "removed");
  assert.equal(removed.body.job.removedBy, "admin");
  assert.equal(removed.body.job.removalReason, "Nội dung lừa đảo");
  assert.equal(removed.body.job.boostMode, "none");
  assert.equal(removed.body.job.boostUntil, null);
  assert.equal(removed.body.job.boosted, false);

  const fresh = await Job.findById(job._id).lean();
  assert.equal(fresh.status, "removed");
  assert.equal(fresh.removedBy, "admin");
  assert.equal(fresh.moderatedBy, admin.email);
  assert.ok(fresh.moderatedAt instanceof Date);
  assert.equal(fresh.autoRenewBoost, false);
  assert.equal(fresh.boostPackageDays, 0);
  assert.equal(fresh.boostCreditsPaid, 0);
  assert.equal(fresh.boostChargeSeq, 1);

  // KHÔNG hoàn bất kỳ credit nào (kể cả gói đẩy trả trước còn 28 ngày)
  const wallet = await CreditWallet.findOne({ companyId: `${company._id}` }).lean();
  assert.equal(wallet.balance, 500);
  assert.equal(
    await CreditTransaction.countDocuments({ companyId: `${company._id}`, type: "boost_refund" }),
    0
  );

  // Thông báo in-app + audit
  const notices = await Notification.find({ companyId: `${company._id}`, type: "job_removed_by_admin" }).lean();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].jobId, `${job._id}`);
  const audit = await AdminAuditLog.findOne({ action: "job.remove", targetId: `${job._id}` }).lean();
  assert.equal(audit.adminEmail, admin.email);
  assert.equal(audit.metadata.refunded, 0);

  // Gỡ lần 2 -> lỗi
  const removeAgain = await call(adminController.removeJob, {
    ...root,
    params: { id: `${job._id}` },
    body: { reason: "Lý do khác" },
  });
  assert.equal(removeAgain.body.code, "error");

  // Khôi phục tin còn hạn -> active, đẩy TOP không tự bật lại
  const restored = await call(adminController.restoreJob, {
    ...root,
    params: { id: `${job._id}` },
  });
  assert.equal(restored.body.code, "success");
  assert.equal(restored.body.job.status, "active");
  assert.equal(restored.body.job.removedBy, "");
  assert.equal(restored.body.job.removalReason, "");
  assert.equal(restored.body.job.boosted, false);
  const restoredNotice = await Notification.countDocuments({
    companyId: `${company._id}`,
    type: "job_restored_by_admin",
  });
  assert.equal(restoredNotice, 1);

  const restoreAgain = await call(adminController.restoreJob, {
    ...root,
    params: { id: `${job._id}` },
  });
  assert.equal(restoreAgain.body.code, "error");

  // Tin do nhà tuyển dụng tự gỡ -> admin không khôi phục
  const companyRemoved = await Job.create({
    companyId: `${company._id}`,
    title: "Tin công ty tự gỡ",
    status: "removed",
    removedBy: "company",
    removedAt: new Date(),
    expiresAt: new Date(now + 86400000),
  });
  const restoreCompanyRemoved = await call(adminController.restoreJob, {
    ...root,
    params: { id: `${companyRemoved._id}` },
  });
  assert.equal(restoreCompanyRemoved.body.code, "error");

  // Tin admin gỡ nhưng đã hết hạn đăng -> không khôi phục
  const expiredRemoved = await Job.create({
    companyId: `${company._id}`,
    title: "Tin admin gỡ đã hết hạn",
    status: "removed",
    removedBy: "admin",
    removedAt: new Date(),
    expiresAt: new Date(now - 86400000),
  });
  const restoreExpired = await call(adminController.restoreJob, {
    ...root,
    params: { id: `${expiredRemoved._id}` },
  });
  assert.equal(restoreExpired.body.code, "error");

  // Danh sách tin: lọc trạng thái hiệu lực + tìm kiếm theo tên công ty / tiêu đề
  const activeJob = await Job.create({
    companyId: `${company._id}`,
    title: "Đang tuyển Java",
    expiresAt: new Date(now + 5 * 86400000),
    boostMode: "daily",
    boostUntil: new Date(now + 86400000),
    boostStartedAt: new Date(),
  });
  const expiredJob = await Job.create({
    companyId: `${company._id}`,
    title: "Tin đã hết hạn",
    expiresAt: new Date(now - 86400000),
  });

  const activeList = await call(adminController.listJobs, {
    ...root,
    query: { status: "active", companyId: `${company._id}`, limitItems: "50" },
  });
  assert.equal(activeList.body.code, "success");
  assert.equal(activeList.body.jobs.every((j) => j.status === "active"), true);
  assert.equal(activeList.body.jobs.some((j) => j.id === `${job._id}`), true);
  assert.equal(activeList.body.jobs.some((j) => j.id === `${expiredJob._id}`), false);

  const expiredList = await call(adminController.listJobs, {
    ...root,
    query: { status: "expired", companyId: `${company._id}` },
  });
  assert.equal(expiredList.body.jobs.some((j) => j.id === `${expiredJob._id}`), true);
  assert.equal(expiredList.body.jobs.some((j) => j.id === `${activeJob._id}`), false);

  const removedList = await call(adminController.listJobs, {
    ...root,
    query: { status: "removed", companyId: `${company._id}` },
  });
  assert.equal(removedList.body.jobs.some((j) => j.id === `${expiredRemoved._id}`), true);
  assert.equal(removedList.body.jobs.every((j) => j.status === "removed"), true);

  const boostedList = await call(adminController.listJobs, {
    ...root,
    query: { status: "boosted", companyId: `${company._id}` },
  });
  assert.equal(boostedList.body.jobs.some((j) => j.id === `${activeJob._id}`), true);
  assert.equal(boostedList.body.jobs.every((j) => j.boosted === true), true);

  const keywordList = await call(adminController.listJobs, {
    ...root,
    query: { keyword: "Vi Phạm", limitItems: "50" },
  });
  assert.equal(keywordList.body.code, "success");
  assert.equal(keywordList.body.jobs.some((j) => j.id === `${activeJob._id}`), true);

  const detail = await call(adminController.getJob, {
    ...root,
    params: { id: `${activeJob._id}` },
  });
  assert.equal(detail.body.code, "success");
  assert.equal(detail.body.job.id, `${activeJob._id}`);
  assert.equal(detail.body.company.id, `${company._id}`);
  assert.equal(Array.isArray(detail.body.transactions), true);

  const badStatus = await call(adminController.listJobs, {
    ...root,
    query: { status: "unknown-status" },
  });
  assert.equal(badStatus.body.code, "error");
});

test("quản trị đơn nạp: danh sách, chi tiết và đối soát VNPay đơn lẻ / hàng loạt", { skip }, async () => {
  const accountant = await newAdmin({ role: "accountant" });
  const root = authReq(accountant);
  const companyA = await newCompany("Công ty Đơn A", "orders-a@example.com");
  const companyB = await newCompany("Công ty Đơn B", "orders-b@example.com");
  const companyC = await newCompany("Công ty Đơn C", "orders-c@example.com");
  const companyD = await newCompany("Công ty Đơn D", "orders-d@example.com");

  const paidOrder = await createOrder(companyA._id, {
    packId: "pack_99",
    packName: "Gói Khởi Đầu",
    credits: 100,
    amountVnd: 99000,
  });
  await completeTopupOrder({
    txnRef: paidOrder.txnRef,
    amountVnd: 99000,
    responseCode: "00",
    transactionNo: "14002222",
    bankCode: "NCB",
  });
  const pendingOrder = await createOrder(companyA._id);
  const reconcileOrder = await createOrder(companyC._id);
  const cancelledOrder = await createOrder(companyB._id, {
    status: "cancelled",
    cancelledAt: new Date(),
    cancelReason: "expired",
  });
  const batchOrder = await createOrder(companyD._id);

  const list = await call(adminController.listOrders, {
    ...root,
    query: { companyId: `${companyA._id}`, limitItems: "10" },
  });
  assert.equal(list.body.code, "success");
  assert.equal(list.body.totalRecord, 2);
  assert.equal(list.body.orders.every((o) => o.companyId === `${companyA._id}`), true);
  assert.equal(list.body.orders[0].companyName.startsWith("Công ty Đơn A"), true);
  assert.equal(list.body.summary.paidOrders >= 1, true);
  assert.equal(list.body.summary.paidAmountVnd >= 99000, true);
  assert.equal(typeof list.body.statusCounts.paid, "number");

  const pendingOnly = await call(adminController.listOrders, {
    ...root,
    query: { status: "pending", keyword: pendingOrder.txnRef },
  });
  assert.equal(pendingOnly.body.code, "success");
  assert.equal(pendingOnly.body.totalRecord, 1);
  assert.equal(pendingOnly.body.orders[0].id, `${pendingOrder._id}`);

  const byCompanyName = await call(adminController.listOrders, {
    ...root,
    query: { keyword: "Đơn B" },
  });
  assert.equal(byCompanyName.body.orders.some((o) => o.id === `${cancelledOrder._id}`), true);

  const badStatus = await call(adminController.listOrders, {
    ...root,
    query: { status: "invalid" },
  });
  assert.equal(badStatus.body.code, "error");

  const detail = await call(adminController.getOrder, {
    ...root,
    params: { id: `${paidOrder._id}` },
  });
  assert.equal(detail.body.code, "success");
  assert.equal(detail.body.order.status, "paid");
  assert.equal(detail.body.order.companyEmail, "orders-a@example.com");
  assert.equal(detail.body.order.transaction.type, "topup");
  assert.equal(detail.body.order.transaction.amount, 100);

  await withVnpayEnv(async () => {
    const responses = new Map([
      [reconcileOrder.txnRef, makeQueryResponse(reconcileOrder)],
      [batchOrder.txnRef, makeQueryResponse(batchOrder)],
    ]);
    const fetchCalls = [];
    const mockFetch = async (url, options) => {
      const body = JSON.parse(options.body);
      fetchCalls.push(body);
      return { ok: true, status: 200, json: async () => responses.get(body.vnp_TxnRef) };
    };

    await withGlobalFetch(mockFetch, async () => {
      const single = await call(adminController.reconcileOrder, {
        ...root,
        params: { id: `${reconcileOrder._id}` },
      });
      assert.equal(single.body.code, "success");
      assert.equal(single.body.status, "paid");
      assert.equal(single.body.credited, true);
      assert.equal(single.body.order.status, "paid");
      assert.equal(single.body.balance, 220);
      assert.equal(fetchCalls.length, 1);
      assert.equal(fetchCalls[0].vnp_TxnRef, reconcileOrder.txnRef);

      const freshReconcileOrder = await TopupOrder.findById(reconcileOrder._id).lean();
      assert.equal(freshReconcileOrder.status, "paid");
      assert.equal(freshReconcileOrder.reconcileStatus, "matched");
      assert.equal((await CreditWallet.findOne({ companyId: `${companyC._id}` }).lean()).balance, 220);
      assert.equal(
        await AdminAuditLog.countDocuments({ action: "order.reconcile", targetId: `${reconcileOrder._id}` }),
        1
      );

      const batch = await call(adminController.reconcilePending, {
        ...root,
        body: { limit: 20, olderThanMinutes: 0 },
      });
      assert.equal(batch.body.code, "success");
      assert.equal(batch.body.summary.checked >= 1, true);
      assert.equal(batch.body.summary.paid >= 1, true);
      assert.equal(batch.body.summary.credited >= 1, true);
      assert.equal((await TopupOrder.findById(batchOrder._id).lean()).status, "paid");
      assert.equal(
        await AdminAuditLog.countDocuments({ action: "order.reconcile_pending" }),
        1
      );
    });
  });
});

test("cộng credit thủ công: idempotent, ghi sổ admin_refund, thông báo, audit và validate", { skip }, async () => {
  const admin = await newAdmin({ role: "accountant" });
  const root = authReq(admin);
  const company = await newCompany("Công ty Hoàn Credit", "refund@example.com");

  const payload = {
    companyId: `${company._id}`,
    credits: 120,
    reason: "Bồi thường sự cố đẩy tin",
    idempotencyKey: "ticket-001",
  };

  const first = await call(adminController.refundCredits, { ...root, body: payload });
  assert.equal(first.body.code, "success");
  assert.equal(first.body.duplicate, false);
  assert.equal(first.body.balance, 120);
  assert.equal(first.body.transaction.type, "admin_refund");
  assert.equal(first.body.transaction.direction, "in");
  assert.equal(first.body.transaction.signedAmount, 120);

  const tx = await CreditTransaction.findOne({ companyId: `${company._id}` }).lean();
  assert.equal(tx.type, "admin_refund");
  assert.equal(tx.amount, 120);
  assert.equal(tx.balanceAfter, 120);
  assert.equal(tx.meta.adminEmail, admin.email);
  assert.equal(tx.meta.reason, "Bồi thường sự cố đẩy tin");
  assert.equal((await CreditWallet.findOne({ companyId: `${company._id}` }).lean()).balance, 120);

  const notices = await Notification.find({ companyId: `${company._id}`, type: "admin_refund" }).lean();
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /120 credit/);

  const audits = await AdminAuditLog.find({ action: "credits.refund" }).lean();
  assert.equal(audits.length, 1);
  assert.equal(audits[0].targetId, `${company._id}`);
  assert.equal(audits[0].metadata.credits, 120);

  // Gọi lại cùng idempotencyKey -> không cộng trùng, không báo/audit trùng
  const second = await call(adminController.refundCredits, { ...root, body: payload });
  assert.equal(second.body.code, "success");
  assert.equal(second.body.duplicate, true);
  assert.equal(second.body.balance, 120);
  assert.equal(await CreditTransaction.countDocuments({ companyId: `${company._id}` }), 1);
  assert.equal(await Notification.countDocuments({ companyId: `${company._id}`, type: "admin_refund" }), 1);
  assert.equal(await AdminAuditLog.countDocuments({ action: "credits.refund" }), 1);

  // Validate dữ liệu
  const invalidCases = [
    { ...payload, companyId: "bad-id" },
    { ...payload, companyId: new mongoose.Types.ObjectId().toString() },
    { ...payload, credits: 0 },
    { ...payload, credits: -5 },
    { ...payload, credits: 1.5 },
    { ...payload, credits: "abc" },
    { ...payload, credits: 100001 },
    { ...payload, reason: "x" },
    { ...payload, idempotencyKey: "bad key!" },
  ];
  for (const body of invalidCases) {
    const res = await call(adminController.refundCredits, { ...root, body });
    assert.equal(res.body.code, "error", `phải từ chối: ${JSON.stringify(body)}`);
  }
  assert.equal(await CreditTransaction.countDocuments({ companyId: `${company._id}` }), 1);

  // Không có idempotencyKey -> vẫn tạo giao dịch mới bình thường
  const third = await call(adminController.refundCredits, {
    ...root,
    body: { companyId: `${company._id}`, credits: 30, reason: "Hỗ trợ thêm" },
  });
  assert.equal(third.body.code, "success");
  assert.equal(third.body.duplicate, false);
  assert.equal(third.body.balance, 150);
  assert.equal(await CreditTransaction.countDocuments({ companyId: `${company._id}` }), 2);

  // Sổ cái toàn hệ thống: lọc theo loại + tìm kiếm theo tên công ty
  const ledger = await call(adminController.listCreditTransactions, {
    ...root,
    query: { type: "admin_refund", keyword: "Hoàn Credit", limitItems: "10" },
  });
  assert.equal(ledger.body.code, "success");
  assert.equal(ledger.body.totalRecord, 2);
  assert.equal(ledger.body.transactions.every((t) => t.type === "admin_refund"), true);
  assert.equal(ledger.body.transactions[0].companyName.startsWith("Công ty Hoàn Credit"), true);

  const badType = await call(adminController.listCreditTransactions, {
    ...root,
    query: { type: "not-a-type" },
  });
  assert.equal(badType.body.code, "error");
});

test("dashboard quản trị và nhật ký thao tác trả số liệu khớp DB", { skip }, async () => {
  const admin = await newAdmin({ role: "admin" });
  const root = authReq(admin);

  const dashboard = await call(adminController.getDashboard, root);
  assert.equal(dashboard.body.code, "success");

  const metrics = dashboard.body.metrics;
  const [
    userTotal,
    companyTotal,
    jobTotal,
    orderPaidAgg,
    walletAgg,
    topupAgg,
  ] = await Promise.all([
    AccountUser.countDocuments({}),
    AccountCompany.countDocuments({}),
    Job.countDocuments({}),
    TopupOrder.aggregate([
      { $match: { status: "paid" } },
      { $group: { _id: null, count: { $sum: 1 }, amountVnd: { $sum: "$amountVnd" }, credits: { $sum: "$credits" } } },
    ]),
    CreditWallet.aggregate([{ $group: { _id: null, balance: { $sum: "$balance" } } }]),
    CreditTransaction.aggregate([
      { $match: { type: "topup", direction: "in" } },
      { $group: { _id: null, amount: { $sum: "$amount" } } },
    ]),
  ]);
  const paid = orderPaidAgg[0] || { count: 0, amountVnd: 0, credits: 0 };

  assert.equal(metrics.users.total, userTotal);
  assert.equal(metrics.companies.total, companyTotal);
  assert.equal(metrics.jobs.total, jobTotal);
  assert.equal(metrics.revenue.totalOrders, paid.count);
  assert.equal(metrics.revenue.totalVnd, paid.amountVnd);
  assert.equal(metrics.revenue.totalCredits, paid.credits);
  assert.equal(metrics.credits.walletBalanceTotal, walletAgg[0]?.balance || 0);
  assert.equal(metrics.credits.topupTotal, topupAgg[0]?.amount || 0);
  assert.equal(metrics.orders.paid, paid.count);
  assert.equal(metrics.revenue.byDay.length, 14);
  assert.equal(metrics.revenue.byPack.length >= 1, true);
  assert.equal(Array.isArray(metrics.topCompanies), true);
  assert.equal(dashboard.body.recentOrders.length <= 5, true);
  assert.equal(dashboard.body.recentTransactions.length <= 5, true);
  assert.equal(dashboard.body.recentTransactions[0].companyName !== undefined, true);

  const logs = await call(adminController.listAuditLogs, {
    ...root,
    query: { limitItems: "100" },
  });
  assert.equal(logs.body.code, "success");
  assert.equal(logs.body.totalRecord, await AdminAuditLog.countDocuments({}));
  const actions = new Set(logs.body.logs.map((item) => item.action));
  assert.equal(actions.has("job.remove"), true);
  assert.equal(actions.has("job.restore"), true);
  assert.equal(actions.has("order.reconcile"), true);
  assert.equal(actions.has("credits.refund"), true);

  const onlyRefund = await call(adminController.listAuditLogs, {
    ...root,
    query: { action: "credits.refund" },
  });
  assert.equal(onlyRefund.body.logs.every((item) => item.action === "credits.refund"), true);
  assert.equal(onlyRefund.body.totalRecord >= 1, true);

  const badAdminId = await call(adminController.listAuditLogs, {
    ...root,
    query: { adminId: "bad-id" },
  });
  assert.equal(badAdminId.body.code, "error");
});
