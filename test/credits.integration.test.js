import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, test } from "node:test";
import mongoose from "mongoose";
import { buildSignData } from "../helper/vnpay.helper.js";
import * as walletController from "../controller/wallet.controller.js";
import { createNotification } from "../service/credit.service.js";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import TopupOrder from "../model/topup-order.model.js";
import Notification from "../model/notification.model.js";
import Job from "../model/job.model.js";
import AccountCompany from "../model/account-company.model.js";
import {
  debitCredits,
  creditCredits,
  completeTopupOrder,
} from "../service/credit.service.js";
import { runDailyBoostCharges } from "../service/boostScheduler.service.js";
import { jobCreate, deleteJobDel } from "../controller/company.controller.js";
import { boostJob, unboostJob } from "../controller/boost.controller.js";
import { search } from "../controller/search.controller.js";

/**
 * Test tích hợp ví credit / VNPay / đẩy tin / sắp xếp TOP trên MongoDB thật.
 * Chỉ chạy khi có biến môi trường TEST_MONGO_URI, ví dụ:
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27018/itjobs_credits_test npm run test:credits:integration
 */
const MONGO_URI = process.env.TEST_MONGO_URI;
const skip = MONGO_URI ? false : "Thiếu TEST_MONGO_URI — bỏ qua test tích hợp.";
const DAY = 86_400_000;

let seq = 0;
const newCompanyId = () => new mongoose.Types.ObjectId().toString();

const VNP_SECRET = "TESTSECRET_CREDITS";
const signQuery = (params, secret = VNP_SECRET) => ({
  ...params,
  vnp_SecureHash: crypto
    .createHmac("sha512", secret)
    .update(buildSignData(params))
    .digest("hex"),
});

const capture = () => {
  const state = { body: null, status: 200, redirect: null };
  const res = {
    json: (data) => {
      state.body = data;
    },
    status: (code) => {
      state.status = code;
      return res;
    },
    redirect: (code, url) => {
      state.status = code;
      state.redirect = url;
    },
  };
  return { state, res };
};

const call = async (handler, req) => {
  const { state, res } = capture();
  await handler(req, res);
  return state;
};

const seedWallet = (companyId, balance) =>
  CreditWallet.create({ companyId, balance });

const createActiveJob = (companyId, overrides = {}) => {
  const now = Date.now();
  seq += 1;
  return Job.create({
    companyId,
    title: `Job ${seq}`,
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
    expiresAt: new Date(now + 30 * DAY),
    ...overrides,
  });
};

before(async () => {
  if (!MONGO_URI) return;
  await mongoose.connect(MONGO_URI);
  await Promise.all([
    CreditWallet.init(),
    CreditTransaction.init(),
    TopupOrder.init(),
    Notification.init(),
    Job.init(),
    AccountCompany.init(),
  ]);
  await mongoose.connection.db.dropDatabase();
  await Promise.all([
    CreditWallet.init(),
    CreditTransaction.init(),
    TopupOrder.init(),
    Notification.init(),
    Job.init(),
    AccountCompany.init(),
  ]);
});

after(async () => {
  if (!MONGO_URI) return;
  await mongoose.disconnect();
});

/* ------------------------------------------------------------------ */
/* VNPay: cộng credit đúng 1 lần dù return + IPN gọi song song        */
/* ------------------------------------------------------------------ */

test("VNPay xác nhận thành công nhiều lần song song chỉ cộng credit 1 lần", { skip }, async () => {
  const companyId = newCompanyId();
  const orderId = new mongoose.Types.ObjectId();
  const order = await TopupOrder.create({
    _id: orderId,
    companyId,
    packId: "pack_99",
    packName: "Gói Khởi Đầu",
    credits: 100,
    amountVnd: 99000,
    txnRef: orderId.toString(),
  });

  const results = await Promise.all(
    Array.from({ length: 5 }).map(() =>
      completeTopupOrder({
        txnRef: order.txnRef,
        amountVnd: 99000,
        responseCode: "00",
        transactionNo: "123456",
        bankCode: "NCB",
      })
    )
  );
  assert.ok(results.every((item) => item.ok));
  assert.equal(results.filter((item) => !item.alreadyProcessed).length, 1);

  // Gọi lại lần nữa (IPN retry) vẫn không cộng thêm.
  const again = await completeTopupOrder({
    txnRef: order.txnRef,
    amountVnd: 99000,
    responseCode: "00",
  });
  assert.equal(again.ok, true);
  assert.equal(again.alreadyProcessed, true);

  const wallet = await CreditWallet.findOne({ companyId }).lean();
  assert.equal(wallet.balance, 100);
  const topups = await CreditTransaction.countDocuments({ companyId, type: "topup" });
  assert.equal(topups, 1);
  const freshOrder = await TopupOrder.findById(orderId).lean();
  assert.equal(freshOrder.status, "paid");
  assert.ok(freshOrder.paidAt instanceof Date);

  // Sai số tiền => từ chối, không đổi trạng thái đơn.
  const secondId = new mongoose.Types.ObjectId();
  const second = await TopupOrder.create({
    _id: secondId,
    companyId,
    packId: "pack_199",
    packName: "Gói Chuyên Nghiệp",
    credits: 220,
    amountVnd: 199000,
    txnRef: secondId.toString(),
  });
  const wrongAmount = await completeTopupOrder({
    txnRef: second.txnRef,
    amountVnd: 99000,
    responseCode: "00",
  });
  assert.equal(wrongAmount.ok, false);
  assert.equal(wrongAmount.reason, "invalid_amount");
  assert.equal((await TopupOrder.findById(secondId).lean()).status, "pending");

  // Thanh toán thất bại => đánh dấu failed, không cộng credit.
  const failed = await completeTopupOrder({
    txnRef: second.txnRef,
    amountVnd: 199000,
    responseCode: "24",
  });
  assert.equal(failed.reason, "payment_failed");
  assert.equal((await TopupOrder.findById(secondId).lean()).status, "failed");
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 100);
});

/* ------------------------------------------------------------------ */
/* Trừ credit nguyên tử: không bao giờ âm ví                           */
/* ------------------------------------------------------------------ */

test("trừ credit song song không bao giờ làm ví âm", { skip }, async () => {
  const companyId = newCompanyId();
  await seedWallet(companyId, 100);

  const attempts = await Promise.allSettled(
    Array.from({ length: 10 }).map((_, index) =>
      debitCredits({
        companyId,
        credits: 30,
        type: "boost_daily",
        description: `Trừ thử ${index}`,
        idempotencyKey: `race:${companyId}:${index}`,
      })
    )
  );
  const ok = attempts.filter((item) => item.status === "fulfilled");
  const failed = attempts.filter((item) => item.status === "rejected");
  assert.equal(ok.length, 3);
  assert.equal(failed.length, 7);
  assert.ok(failed.every((item) => item.reason.code === "INSUFFICIENT_CREDITS"));

  const wallet = await CreditWallet.findOne({ companyId }).lean();
  assert.equal(wallet.balance, 10);
  const txCount = await CreditTransaction.countDocuments({ companyId });
  assert.equal(txCount, 3);

  // Cùng idempotencyKey không trừ 2 lần.
  const dupCompany = newCompanyId();
  await seedWallet(dupCompany, 100);
  const first = await creditCredits({
    companyId: dupCompany,
    credits: 20,
    type: "topup",
    idempotencyKey: `dup:${dupCompany}`,
  });
  const second = await creditCredits({
    companyId: dupCompany,
    credits: 20,
    type: "topup",
    idempotencyKey: `dup:${dupCompany}`,
  });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal((await CreditWallet.findOne({ companyId: dupCompany }).lean()).balance, 120);
});

/* ------------------------------------------------------------------ */
/* Đăng tin thu credit, gỡ tin mềm, không hoàn credit đăng tin         */
/* ------------------------------------------------------------------ */

test("đăng tin trừ đúng credit theo thời hạn; gỡ tin là ẩn mềm, không hoàn credit đăng", { skip }, async () => {
  const companyId = newCompanyId();
  await seedWallet(companyId, 100);

  const created = await call(jobCreate, {
    account: { id: companyId },
    body: {
      title: "Tuyển Frontend React",
      salaryMin: "1000",
      salaryMax: "2000",
      currency: "USD",
      position: "junior",
      workingForm: "office",
      technologies: "React, TypeScript",
      description: "<p>Mô tả công việc</p>",
      durationDays: "60",
    },
    files: [],
  });
  assert.equal(created.body.code, "success");
  assert.equal(created.body.balance, 21);
  assert.equal(created.body.job.creditsCharged, 79);
  const jobId = created.body.job.id;
  const job = await Job.findById(jobId).lean();
  assert.equal(job.status, "active");
  assert.equal(job.durationDays, 60);
  assert.equal(job.postingCredits, 79);
  assert.ok(job.expiresAt.getTime() - Date.now() > 59 * DAY);

  // Không đủ credit => từ chối, không tạo tin.
  const before = await Job.countDocuments({ companyId });
  const failed = await call(jobCreate, {
    account: { id: companyId },
    body: {
      title: "Tin thứ hai",
      salaryMin: "0",
      salaryMax: "0",
      currency: "USD",
      position: "junior",
      workingForm: "office",
      technologies: "Node.js",
      description: "",
      durationDays: "30",
    },
    files: [],
  });
  assert.equal(failed.body.code, "error");
  assert.match(failed.body.message, /Cần 49 credit/);
  assert.equal(await Job.countDocuments({ companyId }), before);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 21);

  // Gỡ tin: chuyển removed, dữ liệu vẫn còn trong DB, không hoàn credit đăng tin.
  const removed = await call(deleteJobDel, {
    account: { id: companyId },
    params: { id: jobId },
  });
  assert.equal(removed.body.code, "success");
  assert.equal(removed.body.refund.credits, 0);
  assert.equal(removed.body.balance, 21);
  const removedJob = await Job.findById(jobId).lean();
  assert.equal(removedJob.status, "removed");
  assert.ok(removedJob.removedAt instanceof Date);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 21);
  const refunds = await CreditTransaction.countDocuments({
    companyId,
    type: "boost_refund",
  });
  assert.equal(refunds, 0);
});

/* ------------------------------------------------------------------ */
/* Đẩy TOP trả trước: gỡ sau 10 ngày hoàn 83 credit                    */
/* ------------------------------------------------------------------ */

test("đẩy TOP trả trước 30 ngày, gỡ sau 10 ngày hoàn đúng 83 credit", { skip }, async () => {
  const companyId = newCompanyId();
  await seedWallet(companyId, 500);
  const job = await createActiveJob(companyId);

  const boosted = await call(boostJob, {
    account: { id: companyId },
    params: { id: job.id },
    body: { packageId: "prepaid30" },
  });
  assert.equal(boosted.body.code, "success");
  assert.equal(boosted.body.balance, 251);
  assert.equal(boosted.body.boost.boostMode, "prepaid");
  assert.equal(boosted.body.boost.autoRenewBoost, false);

  // Không thể đẩy chồng khi đang đẩy.
  const duplicate = await call(boostJob, {
    account: { id: companyId },
    params: { id: job.id },
    body: { packageId: "daily" },
  });
  assert.equal(duplicate.body.code, "error");
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 251);

  // Giả lập đã trôi qua 10 ngày (trừ hao 1 phút để không bị ceil thành 11 ngày do độ trễ chạy test).
  const startedAt = new Date(Date.now() - 10 * DAY + 60_000);
  await Job.updateOne(
    { _id: job.id },
    {
      $set: {
        boostStartedAt: startedAt,
        boostUntil: new Date(Date.now() + 20 * DAY),
      },
    }
  );

  const unboosted = await call(unboostJob, {
    account: { id: companyId },
    params: { id: job.id },
  });
  assert.equal(unboosted.body.code, "success");
  assert.equal(unboosted.body.refund.credits, 83);
  assert.equal(unboosted.body.refund.usedDays, 10);
  assert.equal(unboosted.body.refund.unusedDays, 20);
  assert.equal(unboosted.body.refund.unusedValue, 166);
  assert.equal(unboosted.body.balance, 334);

  const fresh = await Job.findById(job.id).lean();
  assert.equal(fresh.boostMode, "none");
  assert.equal(fresh.boostUntil, null);
  assert.equal(fresh.autoRenewBoost, false);

  // Gỡ lần nữa không hoàn thêm.
  const second = await call(unboostJob, {
    account: { id: companyId },
    params: { id: job.id },
  });
  assert.equal(second.body.code, "error");
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 334);
  const refundTx = await CreditTransaction.find({
    companyId,
    type: "boost_refund",
  }).lean();
  assert.equal(refundTx.length, 1);
  assert.equal(refundTx[0].amount, 83);
  assert.equal(refundTx[0].direction, "in");
});

/* ------------------------------------------------------------------ */
/* Cron đẩy theo ngày: trừ mỗi ngày, không trùng, hết credit thì dừng  */
/* ------------------------------------------------------------------ */

test("cron đẩy theo ngày trừ đúng 1 lần/ngày; hết credit tự dừng + thông báo", { skip }, async () => {
  const companyId = newCompanyId();
  await seedWallet(companyId, 100);
  const job = await createActiveJob(companyId);

  // Ngày đầu tiên trừ ngay khi bật.
  const boosted = await call(boostJob, {
    account: { id: companyId },
    params: { id: job.id },
    body: { packageId: "daily" },
  });
  assert.equal(boosted.body.code, "success");
  assert.equal(boosted.body.balance, 85);
  assert.equal(boosted.body.boost.boostMode, "daily");
  assert.equal(boosted.body.boost.autoRenewBoost, true);

  // Chưa tới hạn => cron không trừ.
  const now = new Date();
  const notDue = await runDailyBoostCharges({ now });
  assert.equal(notDue.charged, 0);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 85);

  // Tới hạn ngày 2 => trừ 15 credit, gia hạn thêm 1 ngày.
  const dueAt = new Date(Date.now() + DAY + 60_000);
  const charged = await runDailyBoostCharges({ now: dueAt });
  assert.equal(charged.charged, 1);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 70);
  let fresh = await Job.findById(job.id).lean();
  assert.equal(fresh.boostUntil.getTime(), dueAt.getTime() + DAY);
  assert.equal(fresh.boostMode, "daily");

  // Chạy lại cùng thời điểm => không trừ trùng.
  const repeat = await runDailyBoostCharges({ now: dueAt });
  assert.equal(repeat.charged, 0);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 70);
  const dailyTx = await CreditTransaction.countDocuments({
    companyId,
    type: "boost_daily",
  });
  assert.equal(dailyTx, 2);

  // Ngày 3: chỉ còn 5 credit? Hạ ví xuống 10 để test không đủ 15.
  await CreditWallet.updateOne({ companyId }, { $set: { balance: 10 } });
  const dueAt3 = new Date(dueAt.getTime() + DAY + 60_000);
  const stopped = await runDailyBoostCharges({ now: dueAt3 });
  assert.equal(stopped.stopped, 1);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 10);
  fresh = await Job.findById(job.id).lean();
  assert.equal(fresh.boostMode, "none");
  assert.equal(fresh.autoRenewBoost, false);
  assert.equal(fresh.boostUntil, null);
  const notes = await Notification.find({ companyId, type: "boost_stopped" }).lean();
  assert.equal(notes.length, 1);
  assert.equal(notes[0].jobId, job.id);
  assert.match(notes[0].message, /không đủ/i);

  // Sau khi đã dừng, cron không trừ thêm.
  const afterStop = await runDailyBoostCharges({
    now: new Date(dueAt3.getTime() + 2 * DAY),
  });
  assert.equal(afterStop.charged, 0);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 10);
});

test("gỡ tin khi đang đẩy theo ngày: dừng trừ ngay, không hoàn; gỡ tin khi đẩy trả trước hoàn 50%", { skip }, async () => {
  const companyId = newCompanyId();
  await seedWallet(companyId, 300);
  const dailyJob = await createActiveJob(companyId);

  const daily = await call(boostJob, {
    account: { id: companyId },
    params: { id: dailyJob.id },
    body: { packageId: "daily" },
  });
  assert.equal(daily.body.code, "success");
  assert.equal(daily.body.balance, 285);

  const removed = await call(deleteJobDel, {
    account: { id: companyId },
    params: { id: dailyJob.id },
  });
  assert.equal(removed.body.code, "success");
  assert.equal(removed.body.refund.credits, 0);
  assert.equal(removed.body.balance, 285);
  const freshDaily = await Job.findById(dailyJob.id).lean();
  assert.equal(freshDaily.status, "removed");
  assert.equal(freshDaily.boostMode, "none");
  assert.equal(freshDaily.autoRenewBoost, false);

  // Cron sau khi gỡ tin không trừ thêm.
  const cron = await runDailyBoostCharges({ now: new Date(Date.now() + 2 * DAY) });
  assert.equal(cron.charged, 0);
  assert.equal(cron.stopped, 0);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 285);

  // Tin đang đẩy trả trước 7 ngày, gỡ tin sau ~2 ngày => hoàn 50% của 5 ngày còn lại.
  const prepaidJob = await createActiveJob(companyId);
  const prepaid = await call(boostJob, {
    account: { id: companyId },
    params: { id: prepaidJob.id },
    body: { packageId: "prepaid7" },
  });
  assert.equal(prepaid.body.code, "success");
  assert.equal(prepaid.body.balance, 206); // 285 - 79
  await Job.updateOne(
    { _id: prepaidJob.id },
    {
      $set: {
        boostStartedAt: new Date(Date.now() - 2.5 * DAY),
        boostUntil: new Date(Date.now() + 4.5 * DAY),
      },
    }
  );
  const removedPrepaid = await call(deleteJobDel, {
    account: { id: companyId },
    params: { id: prepaidJob.id },
  });
  // usedDays = ceil(2.5) = 3, unused 4, unusedValue = 4 * 79/7 = 45.14, refund = floor(22.57) = 22
  assert.equal(removedPrepaid.body.refund.credits, 22);
  assert.equal(removedPrepaid.body.balance, 228);
  assert.equal((await Job.findById(prepaidJob.id).lean()).status, "removed");
});

test("không đủ credit khi bật đẩy tin: báo lỗi, không thay đổi job hay ví", { skip }, async () => {
  const companyId = newCompanyId();
  await seedWallet(companyId, 10);
  const job = await createActiveJob(companyId);

  const result = await call(boostJob, {
    account: { id: companyId },
    params: { id: job.id },
    body: { packageId: "daily" },
  });
  assert.equal(result.body.code, "error");
  assert.match(result.body.message, /Cần 15 credit/);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 10);
  const fresh = await Job.findById(job.id).lean();
  assert.equal(fresh.boostMode, "none");
  assert.equal(fresh.boostUntil, null);
  assert.equal(fresh.boostChargeSeq, 0);
  assert.equal(
    await CreditTransaction.countDocuments({ companyId, type: "boost_daily" }),
    0
  );

  // Tin hết hạn không được đẩy TOP.
  const expired = await createActiveJob(companyId, {
    expiresAt: new Date(Date.now() - DAY),
  });
  await CreditWallet.updateOne({ companyId }, { $set: { balance: 100 } });
  const expiredResult = await call(boostJob, {
    account: { id: companyId },
    params: { id: expired.id },
    body: { packageId: "daily" },
  });
  assert.equal(expiredResult.body.code, "error");
  assert.match(expiredResult.body.message, /hết hạn/);
  assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 100);
});

/* ------------------------------------------------------------------ */
/* Tìm kiếm công khai: tin đẩy TOP lên trước, ẩn tin gỡ / hết hạn       */
/* ------------------------------------------------------------------ */

test("tìm kiếm xếp tin đang đẩy TOP lên trước và ẩn tin đã gỡ / hết hạn", { skip }, async () => {
  const companyId = newCompanyId();
  await AccountCompany.create({
    _id: companyId,
    companyName: "Công ty Test Credit",
    logo: "",
  });

  const now = Date.now();
  const ageJob = async (doc, daysAgo) => {
    // Ghi đè createdAt trực tiếp (bỏ qua timestamps) để kiểm tra thứ tự tin thường.
    await Job.collection.updateOne(
      { _id: doc._id },
      { $set: { createdAt: new Date(now - daysAgo * DAY) } }
    );
    return doc;
  };
  const make = (title, overrides) =>
    createActiveJob(companyId, { title, ...overrides });

  await ageJob(await make("Normal old", {}), 5);
  const normalNew = await make("Normal new", {});
  const boostedOld = await make("Boosted old", {
    boostMode: "prepaid",
    boostStartedAt: new Date(now - 2 * DAY),
    boostUntil: new Date(now + 10 * DAY),
  });
  const boostedNew = await make("Boosted new", {
    boostMode: "daily",
    boostStartedAt: new Date(now - 1 * DAY),
    boostUntil: new Date(now + 10 * DAY),
    autoRenewBoost: true,
  });
  const boostExpired = await ageJob(
    await make("Boost expired", {
      boostMode: "prepaid",
      boostStartedAt: new Date(now - 20 * DAY),
      boostUntil: new Date(now - 1 * DAY),
    }),
    3
  );
  await make("Removed job", { status: "removed", removedAt: new Date() });
  await make("Expired job", { expiresAt: new Date(now - DAY) });

  const state = await call(search, {
    query: { company: "Công ty Test Credit", limitItems: "20" },
  });
  assert.equal(state.body.code, "success");
  const ids = state.body.jobs.map((job) => job.id);
  assert.deepEqual(ids.slice(0, 3), [
    boostedNew.id,
    boostedOld.id,
    normalNew.id,
  ]);
  assert.equal(state.body.totalRecord, 5);
  assert.equal(ids.includes(boostExpired.id), true);
  assert.ok(ids.indexOf(normalNew.id) < ids.indexOf(boostExpired.id));
  assert.equal(state.body.jobs.find((job) => job.id === boostedNew.id).boosted, true);
  assert.equal(state.body.jobs.find((job) => job.id === boostExpired.id).boosted, false);
  assert.equal(ids.includes("Removed job"), false);
  assert.equal(
    state.body.jobs.some((job) => job.title === "Removed job" || job.title === "Expired job"),
    false
  );
});

/* ------------------------------------------------------------------ */
/* Controller ví: tạo URL VNPay, return/IPN, lịch sử, thông báo        */
/* ------------------------------------------------------------------ */

test("wallet controller: tạo đơn VNPay, return/IPN idempotent, lịch sử & thông báo", { skip }, async () => {
  const savedEnv = {
    VNP_TMN_CODE: process.env.VNP_TMN_CODE,
    VNP_HASH_SECRET: process.env.VNP_HASH_SECRET,
    VNP_URL: process.env.VNP_URL,
    VNP_RETURN_URL: process.env.VNP_RETURN_URL,
    FRONTEND_URL: process.env.FRONTEND_URL,
  };
  process.env.VNP_TMN_CODE = "TESTCODE";
  process.env.VNP_HASH_SECRET = VNP_SECRET;
  process.env.VNP_URL = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";
  process.env.VNP_RETURN_URL = "http://localhost:4000/company/wallet/vnpay-return";
  process.env.FRONTEND_URL = "http://localhost:3000";

  try {
    const companyId = newCompanyId();
    const reqAuth = {
      account: { id: companyId },
      headers: {},
      ip: "127.0.0.1",
      socket: {},
    };

    // Ví mới: số dư 0, có bảng giá đầy đủ.
    const initial = await call(walletController.getWallet, reqAuth);
    assert.equal(initial.body.code, "success");
    assert.equal(initial.body.wallet.balance, 0);
    assert.equal(initial.body.pricing.packs.length, 4);
    assert.equal(initial.body.pricing.boostPackages.length, 3);

    // Tạo đơn nạp 99.000đ => URL VNPay đúng chữ ký, đơn ở trạng thái pending.
    const created = await call(walletController.createTopup, {
      ...reqAuth,
      body: { packId: "pack_99" },
    });
    assert.equal(created.body.code, "success");
    assert.ok(created.body.paymentUrl.startsWith(process.env.VNP_URL));
    const url = new URL(created.body.paymentUrl);
    assert.equal(url.searchParams.get("vnp_Amount"), "9900000");
    assert.equal(url.searchParams.get("vnp_TxnRef"), created.body.order.txnRef);
    assert.equal(created.body.order.credits, 100);
    const orderId = created.body.order.id;

    // Pack không hợp lệ bị từ chối.
    const invalidPack = await call(walletController.createTopup, {
      ...reqAuth,
      body: { packId: "pack_1" },
    });
    assert.equal(invalidPack.body.code, "error");

    // Giả lập trình duyệt VNPay redirect về với chữ ký hợp lệ.
    const returnQuery = signQuery({
      vnp_Amount: "9900000",
      vnp_BankCode: "NCB",
      vnp_ResponseCode: "00",
      vnp_TransactionNo: "14000001",
      vnp_TransactionStatus: "00",
      vnp_TxnRef: created.body.order.txnRef,
    });
    const returned = await call(walletController.vnpayReturn, { query: returnQuery });
    assert.equal(returned.status, 302);
    assert.ok(
      returned.redirect.startsWith(
        "http://localhost:3000/company-manage/wallet?topup=success"
      )
    );
    assert.match(returned.redirect, /credits=100/);
    assert.match(returned.redirect, /already=0/);
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 100);
    assert.equal((await TopupOrder.findById(orderId).lean()).status, "paid");

    // Chữ ký sai => redirect failed, không cộng credit.
    const tampered = await call(walletController.vnpayReturn, {
      query: { ...returnQuery, vnp_Amount: "10000000" },
    });
    assert.equal(tampered.status, 302);
    assert.match(tampered.redirect, /topup=failed/);
    assert.match(tampered.redirect, /reason=invalid_signature/);
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 100);

    // IPN gọi lại đơn đã thanh toán => RspCode 02, không cộng lần 2.
    const ipnRepeat = await call(walletController.vnpayIpn, { query: returnQuery });
    assert.equal(ipnRepeat.body.RspCode, "02");
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 100);

    // Đơn mới: IPN thành công trước return.
    const created2 = await call(walletController.createTopup, {
      ...reqAuth,
      body: { packId: "pack_199" },
    });
    assert.equal(created2.body.code, "success");
    const ipnQuery = signQuery({
      vnp_Amount: "19900000",
      vnp_BankCode: "NCB",
      vnp_ResponseCode: "00",
      vnp_TransactionNo: "14000002",
      vnp_TransactionStatus: "00",
      vnp_TxnRef: created2.body.order.txnRef,
    });
    const ipnOk = await call(walletController.vnpayIpn, { query: ipnQuery });
    assert.equal(ipnOk.body.RspCode, "00");
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 320);
    // Return đến sau IPN => đã xử lý, already=1, số dư không đổi.
    const returnAfterIpn = await call(walletController.vnpayReturn, { query: ipnQuery });
    assert.match(returnAfterIpn.redirect, /topup=success/);
    assert.match(returnAfterIpn.redirect, /already=1/);
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 320);

    // IPN sai số tiền => RspCode 04, không cộng.
    const created3 = await call(walletController.createTopup, {
      ...reqAuth,
      body: { packId: "pack_499" },
    });
    const wrongAmountIpn = await call(walletController.vnpayIpn, {
      query: signQuery({
        vnp_Amount: "499000",
        vnp_ResponseCode: "00",
        vnp_TransactionNo: "14000003",
        vnp_TxnRef: created3.body.order.txnRef,
      }),
    });
    assert.equal(wrongAmountIpn.body.RspCode, "04");
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 320);

    // Lịch sử giao dịch + thông báo chưa đọc.
    await createNotification({
      companyId,
      type: "boost_stopped",
      title: "Đã dừng đẩy tin",
      message: "Hết credit",
    });
    const txs = await call(walletController.listTransactions, {
      ...reqAuth,
      query: { page: "1", limitItems: "10" },
    });
    assert.equal(txs.body.code, "success");
    assert.equal(txs.body.balance, 320);
    assert.equal(txs.body.totalRecord, 2);
    assert.equal(txs.body.transactions[0].type, "topup");

    const notes = await call(walletController.listNotifications, { ...reqAuth, query: {} });
    // 2 thông báo nạp credit thành công + 1 thông báo dừng đẩy tin vừa tạo.
    assert.equal(notes.body.unreadCount, 3);
    assert.equal(notes.body.notifications[0].title, "Đã dừng đẩy tin");
    assert.equal(
      notes.body.notifications.filter((item) => item.type === "topup_success").length,
      2
    );

    const read = await call(walletController.markNotificationsRead, reqAuth);
    assert.equal(read.body.code, "success");
    const notesAfter = await call(walletController.listNotifications, { ...reqAuth, query: {} });
    assert.equal(notesAfter.body.unreadCount, 0);
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
