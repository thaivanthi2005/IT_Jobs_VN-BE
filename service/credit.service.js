import mongoose from "mongoose";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import TopupOrder from "../model/topup-order.model.js";
import Notification from "../model/notification.model.js";
import {
  calculatePrepaidRefund,
  LOW_BALANCE_THRESHOLD,
} from "../config/credits.js";
import {
  queueLowBalanceEmail,
  queueTopupReceiptEmail,
} from "./email.service.js";

const LOW_BALANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * Dịch vụ ví credit.
 *
 * Nguyên tắc:
 *  - Trừ credit: 1 câu lệnh findOneAndUpdate có điều kiện `balance >= amount`
 *    => nguyên tử, không bao giờ âm dù nhiều request chạy song song.
 *  - Cộng credit: `$inc` nguyên tử, ví được tạo tự động nếu chưa có.
 *  - Mỗi thay đổi đều ghi sổ cái `CreditTransaction`; nếu ghi sổ lỗi thì hoàn
 *    tác lại biến động số dư (compensating rollback).
 *  - `idempotencyKey` unique ngăn cộng/trừ trùng khi retry, VNPay gọi lặp, cron chạy lặp.
 */

const toPositiveInt = (value) => {
  const amount = Math.floor(Number(value));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
};

const insufficientError = (required, balance) => {
  const error = new Error("Số dư credit không đủ!");
  error.code = "INSUFFICIENT_CREDITS";
  error.required = required;
  error.balance = balance;
  return error;
};

export const getWalletBalance = async (companyId) => {
  const wallet = await CreditWallet.findOne({ companyId }).lean();
  return Number(wallet?.balance || 0);
};

/** Trừ credit nguyên tử. Ném lỗi `INSUFFICIENT_CREDITS` nếu ví không đủ. */
export const debitCredits = async ({
  companyId,
  credits,
  type,
  description = "",
  idempotencyKey,
  meta = {},
}) => {
  const amount = toPositiveInt(credits);
  if (!amount) throw new Error("Số credit không hợp lệ!");
  if (!companyId) throw new Error("Thiếu mã công ty!");
  if (!idempotencyKey) throw new Error("Thiếu idempotencyKey cho giao dịch trừ credit!");

  const existing = await CreditTransaction.findOne({ idempotencyKey }).lean();
  if (existing) {
    return {
      duplicate: true,
      transaction: existing,
      balance: await getWalletBalance(companyId),
    };
  }

  const wallet = await CreditWallet.findOneAndUpdate(
    { companyId, balance: { $gte: amount } },
    { $inc: { balance: -amount } },
    { new: true }
  ).lean();

  if (!wallet) {
    const current = await CreditWallet.findOne({ companyId }).lean();
    throw insufficientError(amount, Number(current?.balance || 0));
  }

  try {
    const transaction = await CreditTransaction.create({
      companyId,
      type,
      amount,
      direction: "out",
      balanceAfter: wallet.balance,
      description,
      idempotencyKey,
      meta,
    });
    // Cảnh báo số dư thấp (có cooldown, không chặn giao dịch).
    await notifyLowBalance({ companyId, balance: wallet.balance });
    return {
      duplicate: false,
      transaction: transaction.toObject(),
      balance: wallet.balance,
    };
  } catch (error) {
    // Ghi sổ thất bại => hoàn lại số credit vừa trừ.
    await CreditWallet.updateOne({ companyId }, { $inc: { balance: amount } });
    if (error?.code === 11000) {
      const duplicate = await CreditTransaction.findOne({ idempotencyKey }).lean();
      const current = await CreditWallet.findOne({ companyId }).lean();
      return {
        duplicate: true,
        transaction: duplicate,
        balance: Number(current?.balance || 0),
      };
    }
    throw error;
  }
};

/** Cộng credit nguyên tử. */
export const creditCredits = async ({
  companyId,
  credits,
  type,
  description = "",
  idempotencyKey,
  meta = {},
}) => {
  const amount = toPositiveInt(credits);
  if (!amount) throw new Error("Số credit không hợp lệ!");
  if (!companyId) throw new Error("Thiếu mã công ty!");
  if (!idempotencyKey) throw new Error("Thiếu idempotencyKey cho giao dịch cộng credit!");

  const existing = await CreditTransaction.findOne({ idempotencyKey }).lean();
  if (existing) {
    return {
      duplicate: true,
      transaction: existing,
      balance: await getWalletBalance(companyId),
    };
  }

  let wallet = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      wallet = await CreditWallet.findOneAndUpdate(
        { companyId },
        {
          $inc: { balance: amount },
          $setOnInsert: { companyId },
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      ).lean();
      break;
    } catch (error) {
      // Hai request cộng tiền đầu tiên cùng lúc có thể đụng unique index khi upsert.
      if (error?.code === 11000 && attempt === 0) continue;
      throw error;
    }
  }
  if (!wallet) throw new Error("Không thể cập nhật ví credit!");

  try {
    const transaction = await CreditTransaction.create({
      companyId,
      type,
      amount,
      direction: "in",
      balanceAfter: wallet.balance,
      description,
      idempotencyKey,
      meta,
    });
    // Ví đã lên trên ngưỡng cảnh báo => cho phép gửi cảnh báo lại ở lần sau.
    if (Number(wallet.balance) > LOW_BALANCE_THRESHOLD) {
      await CreditWallet.updateOne(
        { companyId, lowBalanceNotifiedAt: { $ne: null } },
        { $set: { lowBalanceNotifiedAt: null } }
      ).catch(() => undefined);
    }
    return {
      duplicate: false,
      transaction: transaction.toObject(),
      balance: wallet.balance,
    };
  } catch (error) {
    await CreditWallet.updateOne({ companyId }, { $inc: { balance: -amount } });
    if (error?.code === 11000) {
      const duplicate = await CreditTransaction.findOne({ idempotencyKey }).lean();
      return {
        duplicate: true,
        transaction: duplicate,
        balance: await getWalletBalance(companyId),
      };
    }
    throw error;
  }
};

/** Hoàn 50% giá trị ngày chưa dùng khi gỡ đẩy tin trả trước (không áp dụng gói ngày). */
export const refundPrepaidBoost = async ({ job, now = new Date(), reason = "unboost" }) => {
  const calc = calculatePrepaidRefund(job, now);
  if (!calc.eligible || calc.refundCredits <= 0) {
    return {
      ...calc,
      credited: false,
      balance: await getWalletBalance(job.companyId),
      transaction: null,
    };
  }

  const jobId = String(job._id ?? job.id);
  const startedMs = new Date(job.boostStartedAt).getTime();
  const result = await creditCredits({
    companyId: job.companyId,
    credits: calc.refundCredits,
    type: "boost_refund",
    description:
      `Hoàn 50% giá trị ${calc.unusedDays} ngày chưa dùng khi gỡ đẩy tin` +
      ` (${reason === "job_removed" ? "gỡ tin" : "gỡ đẩy"})`,
    idempotencyKey: `boost_refund:${jobId}:${startedMs}`,
    meta: { jobId, ...calc, reason },
  });

  return {
    ...calc,
    credited: !result.duplicate,
    balance: result.balance,
    transaction: result.transaction,
  };
};

export const createNotification = async ({
  companyId,
  type = "system",
  title = "",
  message = "",
  jobId = null,
  meta = {},
}) => {
  try {
    if (!companyId) return null;
    return await Notification.create({ companyId, type, title, message, jobId, meta });
  } catch (error) {
    console.error("[notification] Không thể tạo thông báo:", error.message);
    return null;
  }
};

/**
 * Gửi cảnh báo số dư thấp (in-app + email), tối đa 1 lần / 24 giờ / công ty.
 * Dùng claim nguyên tử trên ví để nhiều request song song không gửi trùng.
 */
export const notifyLowBalance = async ({
  companyId,
  balance,
  threshold = LOW_BALANCE_THRESHOLD,
  now = new Date(),
}) => {
  try {
    const current = Number(balance);
    if (!companyId || !Number.isFinite(current) || current > threshold) return false;

    const cutoff = new Date(new Date(now).getTime() - LOW_BALANCE_COOLDOWN_MS);
    const claimed = await CreditWallet.findOneAndUpdate(
      {
        companyId,
        balance: { $lte: threshold },
        $or: [
          { lowBalanceNotifiedAt: null },
          { lowBalanceNotifiedAt: { $lte: cutoff } },
        ],
      },
      { $set: { lowBalanceNotifiedAt: new Date(now) } },
      { new: true }
    ).lean();
    if (!claimed) return false;

    const message =
      `Ví credit chỉ còn ${current} credit (ngưỡng cảnh báo ${threshold} credit). ` +
      `Nạp thêm credit để tiếp tục đăng tin và đẩy tin lên TOP.`;
    await createNotification({
      companyId,
      type: "low_balance",
      title: "Số dư credit thấp",
      message,
      meta: { balance: current, threshold },
    });
    queueLowBalanceEmail({ companyId, balance: current, threshold }).catch(() => undefined);
    return true;
  } catch (error) {
    console.error("[low-balance]", error.message);
    return false;
  }
};


/**
 * Xử lý kết quả thanh toán VNPay cho đơn nạp (dùng chung cho Return URL và IPN).
 * Idempotent: đơn đã `paid` thì không cộng credit lần 2.
 */
export const completeTopupOrder = async ({
  txnRef,
  amountVnd,
  responseCode = "",
  transactionNo = "",
  bankCode = "",
  payDate = "",
}) => {
  const order = await TopupOrder.findOne({ txnRef: `${txnRef ?? ""}` });
  if (!order) return { ok: false, reason: "order_not_found" };

  // Số tiền VNPay trả về phải khớp đúng đơn hàng.
  if (Math.round(Number(amountVnd)) !== Math.round(Number(order.amountVnd))) {
    return { ok: false, reason: "invalid_amount", order };
  }

  if (responseCode !== "00") {
    if (order.status === "pending") {
      order.status = "failed";
      order.vnpResponseCode = `${responseCode || ""}`;
      order.vnpTransactionNo = `${transactionNo || ""}`;
      order.vnpBankCode = `${bankCode || ""}`;
      order.vnpPayDate = `${payDate || ""}`;
      await order.save();
    }
    return {
      ok: false,
      reason: "payment_failed",
      order,
      alreadyProcessed: order.status === "paid",
    };
  }

  if (order.status === "paid") {
    return { ok: true, alreadyProcessed: true, order };
  }

  const claimed = await TopupOrder.findOneAndUpdate(
    { _id: order._id, status: { $in: ["pending", "failed", "cancelled"] } },
    {
      $set: {
        status: "paid",
        paidAt: new Date(),
        vnpResponseCode: `${responseCode}`,
        vnpTransactionNo: `${transactionNo || ""}`,
        vnpBankCode: `${bankCode || ""}`,
        vnpPayDate: `${payDate || ""}`,
      },
    },
    { new: true }
  );

  if (!claimed) {
    const fresh = await TopupOrder.findById(order._id);
    return {
      ok: fresh?.status === "paid",
      alreadyProcessed: fresh?.status === "paid",
      order: fresh,
      reason: fresh?.status === "paid" ? undefined : "cannot_update_order",
    };
  }

  try {
    const creditResult = await creditCredits({
      companyId: claimed.companyId,
      credits: claimed.credits,
      type: "topup",
      description: `Nạp ${claimed.credits} credit (${claimed.packName || claimed.packId}) qua VNPay`,
      idempotencyKey: `topup:${claimed._id}`,
      meta: {
        orderId: String(claimed._id),
        txnRef: claimed.txnRef,
        transactionNo: `${transactionNo || ""}`,
        bankCode: `${bankCode || ""}`,
      },
    });
    if (!creditResult.duplicate) {
      await createNotification({
        companyId: claimed.companyId,
        type: "topup_success",
        title: "Nạp credit thành công",
        message:
          `Đã cộng ${claimed.credits} credit vào ví từ đơn ${claimed.packName || claimed.packId} ` +
          `(${Number(claimed.amountVnd).toLocaleString("vi-VN")}đ). Số dư hiện tại: ${creditResult.balance} credit.`,
        meta: {
          orderId: String(claimed._id),
          credits: claimed.credits,
          amountVnd: claimed.amountVnd,
          balance: creditResult.balance,
        },
      });
      queueTopupReceiptEmail({ order: claimed, balance: creditResult.balance }).catch(() => undefined);
    }
    return {
      ok: true,
      alreadyProcessed: Boolean(creditResult.duplicate),
      order: claimed,
      balance: creditResult.balance,
      transaction: creditResult.transaction,
    };
  } catch (error) {
    // Cộng credit lỗi => trả đơn về pending để VNPay/IPN có thể thử lại.
    await TopupOrder.updateOne(
      { _id: claimed._id, status: "paid" },
      { $set: { status: "pending", paidAt: null } }
    );
    throw error;
  }
};

/** Tạo mã tham chiếu đơn hàng mới (ObjectId hex, cũng là vnp_TxnRef). */
export const newTxnRef = () => new mongoose.Types.ObjectId().toString();
