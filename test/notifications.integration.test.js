import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import Job from "../model/job.model.js";
import AccountCompany from "../model/account-company.model.js";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import TopupOrder from "../model/topup-order.model.js";
import Notification from "../model/notification.model.js";
import { runExpiryNotifications } from "../service/maintenanceScheduler.service.js";
import {
  creditCredits,
  debitCredits,
  notifyLowBalance,
  completeTopupOrder,
} from "../service/credit.service.js";
import { LOW_BALANCE_THRESHOLD } from "../config/credits.js";

/**
 * Test tích hợp email/thông báo trên MongoDB thật.
 * Chỉ chạy khi có TEST_MONGO_URI, ví dụ:
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27018/itjobs_notify_test npm run test:notifications:integration
 */
const MONGO_URI = process.env.TEST_MONGO_URI;
const skip = MONGO_URI ? false : "Thiếu TEST_MONGO_URI — bỏ qua test tích hợp.";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

let seq = 0;

const createCompany = async () => {
  seq += 1;
  return AccountCompany.create({
    companyName: `Notify Co ${seq}`,
    email: `notify${seq}.${Date.now()}@example.com`,
    password: "hashed-password",
  });
};

const createJob = async (companyId, overrides = {}) => {
  seq += 1;
  return Job.create({
    companyId: String(companyId),
    title: `Notify Job ${seq}`,
    salaryMin: 1000,
    salaryMax: 2000,
    currency: "USD",
    position: "junior",
    workingForm: "office",
    technologies: ["React"],
    description: "<p>Mô tả</p>",
    images: [],
    status: "active",
    durationDays: 30,
    postingCredits: 49,
    expiresAt: new Date(Date.now() + 30 * DAY),
    ...overrides,
  });
};

before(async () => {
  if (!MONGO_URI) return;
  await mongoose.connect(MONGO_URI);
  await Promise.all([
    Job.init(),
    AccountCompany.init(),
    CreditWallet.init(),
    CreditTransaction.init(),
    TopupOrder.init(),
    Notification.init(),
  ]);
  await mongoose.connection.db.dropDatabase();
  await Promise.all([
    Job.init(),
    AccountCompany.init(),
    CreditWallet.init(),
    CreditTransaction.init(),
    TopupOrder.init(),
    Notification.init(),
  ]);
});

after(async () => {
  if (!MONGO_URI) return;
  await mongoose.disconnect();
});

test("nhắc tin sắp hết hạn gửi 1 lần, bỏ qua tin còn xa hoặc đã gỡ", { skip }, async () => {
  const company = await createCompany();
  const now = new Date();
  const expiring = await createJob(company._id, {
    expiresAt: new Date(now.getTime() + 24 * HOUR),
  });
  const far = await createJob(company._id, {
    expiresAt: new Date(now.getTime() + 10 * DAY),
  });
  await createJob(company._id, {
    expiresAt: new Date(now.getTime() + 12 * HOUR),
    status: "removed",
  });

  const first = await runExpiryNotifications({ now });
  assert.equal(first.jobsNotified, 1);

  const notices = await Notification.find({
    companyId: String(company._id),
    type: "job_expiring_soon",
  }).lean();
  assert.equal(notices.length, 1);
  assert.equal(String(notices[0].jobId), String(expiring._id));
  assert.equal((await Job.findById(expiring._id).lean()).expiryNotifiedAt instanceof Date, true);
  assert.equal((await Job.findById(far._id).lean()).expiryNotifiedAt, null);

  // Gọi lại không gửi trùng.
  const second = await runExpiryNotifications({
    now: new Date(now.getTime() + 1000),
  });
  assert.equal(second.jobsNotified, 0);
  assert.equal(
    await Notification.countDocuments({
      companyId: String(company._id),
      type: "job_expiring_soon",
    }),
    1
  );
});

test("nhắc boost sắp hết hạn chỉ áp dụng gói trả trước / gói ngày đã tắt gia hạn", { skip }, async () => {
  const company = await createCompany();
  const now = new Date();
  const prepaid = await createJob(company._id, {
    boostMode: "prepaid",
    boostStartedAt: new Date(now.getTime() - 6 * DAY),
    boostUntil: new Date(now.getTime() + 6 * HOUR),
    boostPackageDays: 7,
    boostCreditsPaid: 79,
    autoRenewBoost: false,
  });
  await createJob(company._id, {
    boostMode: "daily",
    boostStartedAt: now,
    boostUntil: new Date(now.getTime() + 6 * HOUR),
    autoRenewBoost: true,
  });
  await createJob(company._id, {
    boostMode: "prepaid",
    boostStartedAt: new Date(now.getTime() - 29 * DAY),
    boostUntil: new Date(now.getTime() + 20 * DAY),
    boostPackageDays: 30,
    boostCreditsPaid: 249,
  });

  const result = await runExpiryNotifications({ now });
  assert.equal(result.boostsNotified, 1);
  const notices = await Notification.find({
    companyId: String(company._id),
    type: "boost_expiring_soon",
  }).lean();
  assert.equal(notices.length, 1);
  assert.equal(String(notices[0].jobId), String(prepaid._id));

  const again = await runExpiryNotifications({ now: new Date(now.getTime() + 1000) });
  assert.equal(again.boostsNotified, 0);
});

test("cảnh báo số dư thấp có cooldown và reset sau khi nạp lên trên ngưỡng", { skip }, async () => {
  const companyId = new mongoose.Types.ObjectId().toString();
  await CreditWallet.create({ companyId, balance: LOW_BALANCE_THRESHOLD - 5 });

  const first = await notifyLowBalance({
    companyId,
    balance: LOW_BALANCE_THRESHOLD - 5,
  });
  assert.equal(first, true);
  const second = await notifyLowBalance({
    companyId,
    balance: LOW_BALANCE_THRESHOLD - 5,
  });
  assert.equal(second, false);
  assert.equal(
    await Notification.countDocuments({ companyId, type: "low_balance" }),
    1
  );

  // Nạp lên trên ngưỡng => reset cờ; sau đó chi tiêu xuống thấp lại báo tiếp.
  await creditCredits({
    companyId,
    credits: 100,
    type: "topup",
    idempotencyKey: `topup-reset:${companyId}`,
  });
  const wallet = await CreditWallet.findOne({ companyId }).lean();
  assert.ok(wallet.balance > LOW_BALANCE_THRESHOLD);
  assert.equal(wallet.lowBalanceNotifiedAt, null);

  const debit = await debitCredits({
    companyId,
    credits: wallet.balance - (LOW_BALANCE_THRESHOLD - 2),
    type: "job_post",
    idempotencyKey: `debit-low:${companyId}`,
  });
  assert.equal(debit.balance, LOW_BALANCE_THRESHOLD - 2);
  assert.equal(
    await Notification.countDocuments({ companyId, type: "low_balance" }),
    2
  );
});

test("nạp credit thành công tạo thông báo trong ứng dụng đúng 1 lần", { skip }, async () => {
  const companyId = new mongoose.Types.ObjectId().toString();
  const orderId = new mongoose.Types.ObjectId();
  await TopupOrder.create({
    _id: orderId,
    companyId,
    packId: "pack_99",
    packName: "Gói Khởi Đầu",
    credits: 100,
    amountVnd: 99000,
    txnRef: orderId.toString(),
  });

  const first = await completeTopupOrder({
    txnRef: orderId.toString(),
    amountVnd: 99000,
    responseCode: "00",
    transactionNo: "999",
    bankCode: "NCB",
  });
  assert.equal(first.ok, true);
  assert.equal(first.alreadyProcessed, false);

  const repeat = await completeTopupOrder({
    txnRef: orderId.toString(),
    amountVnd: 99000,
    responseCode: "00",
    transactionNo: "999",
    bankCode: "NCB",
  });
  assert.equal(repeat.alreadyProcessed, true);

  const notices = await Notification.find({
    companyId,
    type: "topup_success",
  }).lean();
  assert.equal(notices.length, 1);
  assert.match(notices[0].message, /100 credit/);
});
