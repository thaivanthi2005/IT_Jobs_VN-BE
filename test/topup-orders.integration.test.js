import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import crypto from "node:crypto";
import mongoose from "mongoose";
import TopupOrder from "../model/topup-order.model.js";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import Notification from "../model/notification.model.js";
import AccountCompany from "../model/account-company.model.js";
import {
  reconcileTopupOrder,
  reconcilePendingTopupOrders,
  expireUnpaidTopupOrders,
} from "../service/topupOrder.service.js";
import { completeTopupOrder } from "../service/credit.service.js";
import * as walletController from "../controller/wallet.controller.js";

/**
 * Test tích hợp quản lý đơn nạp & đối soát VNPay trên MongoDB thật.
 * Chỉ chạy khi có TEST_MONGO_URI:
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27022/itjobs_topup_test npm run test:topup-orders:integration
 */
const MONGO_URI = process.env.TEST_MONGO_URI;
const skip = MONGO_URI ? false : "Thiếu TEST_MONGO_URI — bỏ qua test tích hợp.";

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
const savedEnv = {};

const withVnpayEnv = async (fn) => {
  const keys = ["VNP_TMN_CODE", "VNP_HASH_SECRET", "VNP_URL", "VNP_QUERY_URL"];
  for (const key of keys) savedEnv[key] = process.env[key];
  process.env.VNP_TMN_CODE = "TESTCODE";
  process.env.VNP_HASH_SECRET = VNP_SECRET;
  process.env.VNP_URL = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";
  delete process.env.VNP_QUERY_URL;
  try {
    return await fn();
  } finally {
    for (const key of keys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  }
};

const makeQueryResponse = (order, overrides = {}) => {
  const data = {
    vnp_ResponseId: `RESP${++seq}`,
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

const mockFetch = (data, calls) => async (url, options) => {
  calls?.push({ url, options, body: JSON.parse(options.body) });
  return { ok: true, status: 200, json: async () => data };
};

const createOrder = async (companyId, overrides = {}) => {
  const _id = new mongoose.Types.ObjectId();
  seq += 1;
  return TopupOrder.create({
    _id,
    companyId: String(companyId),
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

const newCompanyId = () => new mongoose.Types.ObjectId().toString();

const call = async (handler, req) => {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    redirect(code, url) {
      this.statusCode = code;
      this.redirectTo = url;
      return this;
    },
  };
  await handler(req, res);
  return res;
};

before(async () => {
  if (!MONGO_URI) return;
  await mongoose.connect(MONGO_URI);
  await mongoose.connection.db.dropDatabase();
  await Promise.all([
    TopupOrder.init(),
    CreditWallet.init(),
    CreditTransaction.init(),
    Notification.init(),
    AccountCompany.init(),
  ]);
});

after(async () => {
  if (!MONGO_URI) return;
  await mongoose.disconnect();
});

test("đối soát VNPay thành công: cộng credit đúng 1 lần, lưu kết quả, gọi lại không trừ/cộng thêm", { skip }, async () => {
  await withVnpayEnv(async () => {
    const companyId = newCompanyId();
    const order = await createOrder(companyId);
    const calls = [];

    const first = await reconcileTopupOrder(order, {
      now: new Date("2026-06-01T03:05:00.000Z"),
      fetchImpl: mockFetch(makeQueryResponse(order), calls),
    });

    assert.equal(first.ok, true);
    assert.equal(first.status, "paid");
    assert.equal(first.credited, true);
    assert.equal(first.alreadyPaid, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.vnp_TxnRef, order.txnRef);
    assert.equal(calls[0].body.vnp_TransactionDate, "20260601100000");
    assert.equal(calls[0].body.vnp_Command, "querydr");

    const wallet = await CreditWallet.findOne({ companyId }).lean();
    assert.equal(wallet.balance, 220);
    const ledger = await CreditTransaction.find({ companyId, type: "topup" }).lean();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].idempotencyKey, `topup:${order._id}`);
    assert.equal(ledger[0].amount, 220);

    const paidOrder = await TopupOrder.findById(order._id).lean();
    assert.equal(paidOrder.status, "paid");
    assert.equal(paidOrder.reconcileStatus, "matched");
    assert.equal(paidOrder.vnpTransactionNo.startsWith("1400"), true);
    assert.equal(paidOrder.vnpPayDate, "20260601100000");
    assert.ok(paidOrder.paidAt instanceof Date);
    assert.ok(paidOrder.lastReconciledAt instanceof Date);

    const notices = await Notification.find({ companyId, type: "topup_success" }).lean();
    assert.equal(notices.length, 1);

    // Gọi lại: đơn đã paid, không gọi VNPay lần nữa, không cộng trùng.
    const second = await reconcileTopupOrder(order, {
      now: new Date("2026-06-01T03:06:00.000Z"),
      fetchImpl: mockFetch(makeQueryResponse(order), calls),
    });
    assert.equal(second.ok, true);
    assert.equal(second.alreadyPaid, true);
    assert.equal(second.credited, false);
    assert.equal(calls.length, 1);
    assert.equal(await CreditTransaction.countDocuments({ companyId, type: "topup" }), 1);
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 220);
  });
});

test("đối soát đơn đã hủy nhưng VNPay xác nhận đã thanh toán: vẫn cộng credit (tiền về muộn)", { skip }, async () => {
  await withVnpayEnv(async () => {
    const companyId = newCompanyId();
    const order = await createOrder(companyId, {
      status: "cancelled",
      cancelledAt: new Date(Date.now() - 60 * 1000),
      cancelReason: "expired",
      expiresAt: new Date(Date.now() - 60 * 1000),
    });

    const outcome = await reconcileTopupOrder(order, {
      fetchImpl: mockFetch(makeQueryResponse(order)),
    });
    assert.equal(outcome.ok, true);
    assert.equal(outcome.status, "paid");
    assert.equal(outcome.credited, true);

    const fresh = await TopupOrder.findById(order._id).lean();
    assert.equal(fresh.status, "paid");
    assert.equal(fresh.reconcileStatus, "matched");
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 220);
  });
});

test("đối soát lệch số tiền: không cộng credit, đánh dấu amount_mismatch và không tự hủy", { skip }, async () => {
  await withVnpayEnv(async () => {
    const companyId = newCompanyId();
    const order = await createOrder(companyId, {
      expiresAt: new Date(Date.now() - 60 * 1000),
    });
    const wrongAmount = makeQueryResponse(order, { vnp_Amount: "1000000" });

    const outcome = await reconcileTopupOrder(order, {
      fetchImpl: mockFetch(wrongAmount),
    });
    assert.equal(outcome.ok, false);
    assert.equal(outcome.status, "amount_mismatch");
    const fresh = await TopupOrder.findById(order._id).lean();
    assert.equal(fresh.status, "pending");
    assert.equal(fresh.reconcileStatus, "amount_mismatch");
    assert.equal(await CreditWallet.countDocuments({ companyId }), 0);

    const expired = await expireUnpaidTopupOrders({ fetchImpl: mockFetch(wrongAmount) });
    assert.equal(expired.flagged >= 1, true);
    const stillPending = await TopupOrder.findById(order._id).lean();
    assert.equal(stillPending.status, "pending");
  });
});

test("đối soát giao dịch chưa hoàn tất hoặc lỗi truy vấn: giữ pending và ghi nhận trạng thái", { skip }, async () => {
  await withVnpayEnv(async () => {
    const companyId = newCompanyId();
    const order = await createOrder(companyId);

    const pendingOutcome = await reconcileTopupOrder(order, {
      fetchImpl: mockFetch(makeQueryResponse(order, { vnp_TransactionStatus: "01" })),
    });
    assert.equal(pendingOutcome.ok, false);
    assert.equal(pendingOutcome.status, "pending");
    let fresh = await TopupOrder.findById(order._id).lean();
    assert.equal(fresh.status, "pending");
    assert.equal(fresh.reconcileStatus, "pending");

    const failingFetch = async () => {
      throw new Error("network down");
    };
    const errorOutcome = await reconcileTopupOrder(order, { fetchImpl: failingFetch });
    assert.equal(errorOutcome.ok, false);
    assert.equal(errorOutcome.status, "query_error");
    fresh = await TopupOrder.findById(order._id).lean();
    assert.equal(fresh.status, "pending");
    assert.equal(fresh.reconcileStatus, "query_error");

    const notFoundOutcome = await reconcileTopupOrder(order, {
      fetchImpl: mockFetch(
        makeQueryResponse(order, {
          vnp_ResponseCode: "91",
          vnp_ResponseMessage: "Khong tim thay giao dich",
          vnp_TransactionStatus: "",
        })
      ),
    });
    assert.equal(notFoundOutcome.status, "not_found");
    fresh = await TopupOrder.findById(order._id).lean();
    assert.equal(fresh.status, "pending");
    assert.equal(fresh.reconcileStatus, "not_found");
    assert.equal(await CreditWallet.countDocuments({ companyId }), 0);
  });
});

test("tự hủy đơn pending quá hạn: chỉ hủy đơn quá hạn, tạo thông báo, bỏ qua đơn còn hạn/đã thanh toán", { skip }, async () => {
  const companyId = newCompanyId();
  const now = new Date("2026-06-01T04:00:00.000Z");
  const expired = await createOrder(companyId, {
    expiresAt: new Date(now.getTime() - 60 * 1000),
  });
  const fresh = await createOrder(companyId, {
    expiresAt: new Date(now.getTime() + 10 * 60 * 1000),
  });
  const paid = await createOrder(companyId, {
    status: "paid",
    paidAt: new Date(now.getTime() - 20 * 60 * 1000),
    expiresAt: new Date(now.getTime() - 10 * 60 * 1000),
  });

  const summary = await expireUnpaidTopupOrders({ now, reconcile: false });
  assert.equal(summary.cancelled, 1);

  const cancelledOrder = await TopupOrder.findById(expired._id).lean();
  assert.equal(cancelledOrder.status, "cancelled");
  assert.equal(cancelledOrder.cancelReason, "expired");
  assert.ok(cancelledOrder.cancelledAt instanceof Date);
  assert.equal((await TopupOrder.findById(fresh._id).lean()).status, "pending");
  assert.equal((await TopupOrder.findById(paid._id).lean()).status, "paid");

  const notices = await Notification.find({ companyId, type: "topup_cancelled" }).lean();
  assert.equal(notices.length, 1);
  assert.equal(String(notices[0].meta.orderId), String(expired._id));

  // Chạy lại không hủy trùng / không báo trùng.
  const repeat = await expireUnpaidTopupOrders({ now, reconcile: false });
  assert.equal(repeat.cancelled, 0);
  assert.equal(await Notification.countDocuments({ companyId, type: "topup_cancelled" }), 1);
});

test("đơn quá hạn nhưng VNPay xác nhận đã thanh toán: được cộng credit thay vì hủy", { skip }, async () => {
  await withVnpayEnv(async () => {
    const companyId = newCompanyId();
    const now = new Date("2026-06-01T04:00:00.000Z");
    const order = await createOrder(companyId, {
      expiresAt: new Date(now.getTime() - 60 * 1000),
      credits: 100,
      amountVnd: 99000,
      packId: "pack_99",
      packName: "Gói Khởi Đầu",
    });

    const summary = await expireUnpaidTopupOrders({
      now,
      fetchImpl: mockFetch(makeQueryResponse(order)),
    });
    assert.equal(summary.recovered, 1);
    assert.equal(summary.cancelled, 0);

    const fresh = await TopupOrder.findById(order._id).lean();
    assert.equal(fresh.status, "paid");
    assert.equal(fresh.reconcileStatus, "matched");
    assert.equal((await CreditWallet.findOne({ companyId }).lean()).balance, 100);
  });
});

test("đối soát hàng loạt đơn pending trả về thống kê đúng", { skip }, async () => {
  await withVnpayEnv(async () => {
    const companyId = newCompanyId();
    const paidOrder = await createOrder(companyId);
    const pendingOrder = await createOrder(companyId);

    const responses = new Map([
      [paidOrder.txnRef, makeQueryResponse(paidOrder)],
      [pendingOrder.txnRef, makeQueryResponse(pendingOrder, { vnp_TransactionStatus: "01" })],
    ]);
    const mock = async (url, options) => {
      const body = JSON.parse(options.body);
      return { ok: true, status: 200, json: async () => responses.get(body.vnp_TxnRef) };
    };

    const summary = await reconcilePendingTopupOrders({ limit: 20, fetchImpl: mock });
    assert.equal(summary.checked >= 2, true);
    assert.equal(summary.paid >= 1, true);
    assert.equal(summary.credited >= 1, true);
    assert.equal(summary.pending >= 1, true);
    assert.equal((await TopupOrder.findById(paidOrder._id).lean()).status, "paid");
    assert.equal((await TopupOrder.findById(pendingOrder._id).lean()).status, "pending");
  });
});

test("wallet controller: lịch sử đơn nạp theo công ty, lọc trạng thái, thống kê và chi tiết đơn", { skip }, async () => {
  const companyId = newCompanyId();
  const otherCompanyId = newCompanyId();

  const paidOrder = await createOrder(companyId, {
    credits: 100,
    amountVnd: 99000,
    packId: "pack_99",
    packName: "Gói Khởi Đầu",
  });
  await completeTopupOrder({
    txnRef: paidOrder.txnRef,
    amountVnd: 99000,
    responseCode: "00",
    transactionNo: "14001111",
    bankCode: "NCB",
  });
  const pendingOrder = await createOrder(companyId);
  const failedOrder = await createOrder(companyId, {
    status: "failed",
    vnpResponseCode: "24",
  });
  const otherOrder = await createOrder(otherCompanyId, { status: "paid" });

  const reqAuth = {
    account: { id: companyId },
    headers: {},
    query: { page: "1", limitItems: "10" },
    params: {},
  };

  const all = await call(walletController.listOrders, { ...reqAuth });
  assert.equal(all.body.code, "success");
  assert.equal(all.body.totalRecord, 3);
  assert.equal(all.body.orders.length, 3);
  assert.equal(all.body.orders.some((o) => o.id === String(otherOrder._id)), false);
  assert.equal(all.body.statusCounts.all, 3);
  assert.equal(all.body.statusCounts.paid, 1);
  assert.equal(all.body.statusCounts.pending, 1);
  assert.equal(all.body.statusCounts.failed, 1);
  assert.equal(all.body.statusCounts.cancelled, 0);
  assert.equal(all.body.summary.paidOrders, 1);
  assert.equal(all.body.summary.paidAmountVnd, 99000);
  assert.equal(all.body.summary.paidCredits, 100);

  const paidOnly = await call(walletController.listOrders, {
    ...reqAuth,
    query: { page: "1", limitItems: "10", status: "paid" },
  });
  assert.equal(paidOnly.body.totalRecord, 1);
  assert.equal(paidOnly.body.orders[0].id, String(paidOrder._id));
  assert.equal(paidOnly.body.orders[0].status, "paid");
  assert.equal(paidOnly.body.statusCounts.all, 3);

  const invalidStatus = await call(walletController.listOrders, {
    ...reqAuth,
    query: { status: "unknown" },
  });
  assert.equal(invalidStatus.body.code, "error");

  const detail = await call(walletController.getOrder, {
    ...reqAuth,
    params: { id: String(paidOrder._id) },
  });
  assert.equal(detail.body.code, "success");
  assert.equal(detail.body.order.id, String(paidOrder._id));
  assert.equal(detail.body.order.transaction.amount, 100);
  assert.equal(detail.body.order.transaction.balanceAfter, 100);

  const otherDetail = await call(walletController.getOrder, {
    ...reqAuth,
    params: { id: String(otherOrder._id) },
  });
  assert.equal(otherDetail.body.code, "error");

  const receiptNotPaid = await call(walletController.resendReceipt, {
    ...reqAuth,
    params: { id: String(pendingOrder._id) },
  });
  assert.equal(receiptNotPaid.body.code, "error");
  assert.match(receiptNotPaid.body.message, /thanh toán thành công/);

  const otherReceipt = await call(walletController.resendReceipt, {
    ...reqAuth,
    params: { id: String(otherOrder._id) },
  });
  assert.equal(otherReceipt.body.code, "error");

  // Đơn failed không nằm trong danh sách pending.
  const pendingOnly = await call(walletController.listOrders, {
    ...reqAuth,
    query: { status: "pending" },
  });
  assert.equal(pendingOnly.body.totalRecord, 1);
  assert.equal(pendingOnly.body.orders[0].id, String(pendingOrder._id));
  assert.equal(pendingOnly.body.orders[0].status, "pending");
  assert.equal(failedOrder.status, "failed");
});
