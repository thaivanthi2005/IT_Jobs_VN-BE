import mongoose from "mongoose";
import TopupOrder from "../model/topup-order.model.js";
import { TOPUP_PENDING_EXPIRE_MINUTES } from "../config/credits.js";
import {
  formatVnpayDate,
  isVnpayQueryConfigured,
  queryVnpayTransaction,
} from "../helper/vnpay.helper.js";
import { completeTopupOrder, createNotification } from "./credit.service.js";

/**
 * Đối soát & vòng đời đơn nạp credit VNPay.
 *
 *  - Đơn `pending` quá hạn (`expiresAt`) sẽ bị cron hủy (`cancelled`).
 *    Trước khi hủy, nếu VNPay đã cấu hình QueryDR thì hệ thống truy vấn lại:
 *    nếu VNPay xác nhận đã thanh toán, đơn được cộng credit thay vì bị hủy.
 *  - Nếu tiền về muộn (IPN/return/đối soát sau khi đơn đã hủy hoặc failed),
 *    `completeTopupOrder` vẫn chuyển đơn sang `paid` và cộng credit idempotent.
 *  - Mọi kết quả đối soát được lưu vào `reconcileStatus` / `lastReconciledAt`
 *    / `reconcileNote` để admin và nhà tuyển dụng theo dõi.
 */

const readPositiveNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const getPendingExpireMinutes = () =>
  readPositiveNumber(
    process.env.TOPUP_PENDING_EXPIRE_MINUTES,
    TOPUP_PENDING_EXPIRE_MINUTES
  );

export const getPendingExpireCutoff = (now = new Date(), expireMinutes) => {
  const minutes = readPositiveNumber(expireMinutes, getPendingExpireMinutes());
  return new Date(new Date(now).getTime() - minutes * 60 * 1000);
};

/** Thời gian giao dịch gốc dùng cho QueryDR (vnp_CreateDate của lần tạo thanh toán). */
export const getOrderReconcileDate = (order) => {
  if (order?.vnpPayDate) return `${order.vnpPayDate}`;
  if (order?.vnpCreateDate) return `${order.vnpCreateDate}`;
  const created = order?.createdAt ? new Date(order.createdAt) : new Date();
  return formatVnpayDate(Number.isNaN(created.getTime()) ? new Date() : created);
};

const refreshOrder = async (orderId) => {
  const fresh = await TopupOrder.findById(orderId).lean();
  return fresh;
};

const markReconcile = async (orderId, fields) => {
  try {
    await TopupOrder.updateOne({ _id: orderId }, { $set: fields });
  } catch (error) {
    console.error("[topup-reconcile] Không cập nhật được kết quả đối soát:", error.message);
  }
};

const syncReconcileFields = (orderId, status, note, now) =>
  markReconcile(orderId, {
    reconcileStatus: status,
    lastReconciledAt: now,
    reconcileNote: `${note || ""}`.slice(0, 300),
  });

/**
 * Đối soát một đơn nạp với VNPay QueryDR.
 * Trả về `{ ok, status, credited?, alreadyPaid?, message, order }`.
 * `status`: "paid" | "pending" | "failed" | "amount_mismatch" | "not_found" | "query_error" | "order_not_found".
 */
export const reconcileTopupOrder = async (orderOrId, options = {}) => {
  const now = options.now ? new Date(options.now) : new Date();
  // Luôn đọc trạng thái mới nhất từ DB để tránh xử lý trên bản ghi cũ (stale).
  const orderId = orderOrId?._id ? orderOrId._id : orderOrId;
  const order =
    orderId && mongoose.Types.ObjectId.isValid(`${orderId}`)
      ? await TopupOrder.findById(orderId).lean()
      : null;

  if (!order) {
    return {
      ok: false,
      status: "order_not_found",
      message: "Không tìm thấy đơn nạp credit!",
      order: null,
    };
  }

  if (order.status === "paid") {
    return {
      ok: true,
      status: "paid",
      alreadyPaid: true,
      credited: false,
      message: "Đơn hàng đã được xác nhận thanh toán trước đó.",
      order,
    };
  }

  if (!isVnpayQueryConfigured()) {
    return {
      ok: false,
      status: "query_error",
      message: "Cổng thanh toán VNPay chưa được cấu hình để đối soát!",
      order,
    };
  }

  let result;
  try {
    result = await queryVnpayTransaction({
      txnRef: order.txnRef,
      transactionDate: getOrderReconcileDate(order),
      ipAddr: options.ipAddr || "127.0.0.1",
      now,
      fetchImpl: options.fetchImpl,
    });
  } catch (error) {
    const configuredError = error.code === "VNPAY_NOT_CONFIGURED";
    const message = configuredError
      ? "Cổng thanh toán VNPay chưa được cấu hình đầy đủ!"
      : "Không thể truy vấn VNPay lúc này. Vui lòng thử lại sau ít phút!";
    await syncReconcileFields(
      order._id,
      "query_error",
      `${error.code || "query_failed"}: ${error.message || ""}`,
      now
    );
    return {
      ok: false,
      status: "query_error",
      message,
      order: await refreshOrder(order._id),
    };
  }

  if (!result.isValid) {
    await syncReconcileFields(order._id, "query_error", "invalid_response_signature", now);
    return {
      ok: false,
      status: "query_error",
      message: "Phản hồi VNPay không hợp lệ (sai chữ ký). Vui lòng thử lại!",
      order: await refreshOrder(order._id),
    };
  }

  // 91 = VNPay không tìm thấy giao dịch (khách chưa thanh toán).
  if (result.responseCode === "91") {
    await syncReconcileFields(order._id, "not_found", "querydr:91 transaction_not_found", now);
    return {
      ok: false,
      status: "not_found",
      message: "VNPay chưa ghi nhận giao dịch thanh toán cho đơn này.",
      order: await refreshOrder(order._id),
    };
  }

  if (result.responseCode !== "00") {
    await syncReconcileFields(
      order._id,
      "query_error",
      `querydr:${result.responseCode} ${result.message || ""}`,
      now
    );
    return {
      ok: false,
      status: "query_error",
      message: "Không truy vấn được VNPay lúc này. Vui lòng thử lại sau ít phút!",
      order: await refreshOrder(order._id),
    };
  }

  if (`${result.txnRef}` !== `${order.txnRef}`) {
    await syncReconcileFields(order._id, "query_error", "txn_ref_mismatch", now);
    return {
      ok: false,
      status: "query_error",
      message: "Dữ liệu VNPay trả về không khớp với đơn hàng!",
      order: await refreshOrder(order._id),
    };
  }

  // Số tiền VNPay ghi nhận phải khớp đúng đơn hàng trước khi cộng credit.
  if (Math.round(Number(result.amountVnd)) !== Math.round(Number(order.amountVnd))) {
    await syncReconcileFields(
      order._id,
      "amount_mismatch",
      `vnpay_amount=${result.amountVnd} expected=${order.amountVnd}`,
      now
    );
    return {
      ok: false,
      status: "amount_mismatch",
      message: "Số tiền VNPay ghi nhận không khớp với đơn hàng. Vui lòng liên hệ hỗ trợ!",
      order: await refreshOrder(order._id),
    };
  }

  const txnStatus = `${result.transactionStatus || ""}`;

  if (txnStatus === "00") {
    const outcome = await completeTopupOrder({
      txnRef: order.txnRef,
      amountVnd: order.amountVnd,
      responseCode: "00",
      transactionNo: result.transactionNo,
      bankCode: result.bankCode,
      payDate: result.payDate,
    });
    if (!outcome.ok) {
      await syncReconcileFields(
        order._id,
        "query_error",
        `complete_failed:${outcome.reason || "unknown"}`,
        now
      );
      return {
        ok: false,
        status: "query_error",
        message: outcome.reason === "invalid_amount"
          ? "Số tiền thanh toán không khớp với đơn hàng!"
          : "Không thể ghi nhận thanh toán lúc này. Vui lòng thử lại!",
        order: await refreshOrder(order._id),
      };
    }
    await markReconcile(order._id, {
      reconcileStatus: "matched",
      lastReconciledAt: now,
      reconcileNote: "",
    });
    const fresh = await refreshOrder(order._id);
    const alreadyPaid = Boolean(outcome.alreadyProcessed);
    return {
      ok: true,
      status: "paid",
      credited: !alreadyPaid,
      alreadyPaid,
      message: alreadyPaid
        ? "Đơn hàng đã được xác nhận thanh toán trước đó."
        : "Đã xác nhận thanh toán với VNPay và cộng credit vào ví!",
      order: fresh,
      balance: outcome.balance,
    };
  }

  // 01 = chưa thanh toán xong, 05 = đang xử lý... => vẫn chờ.
  if (txnStatus === "01" || txnStatus === "05" || txnStatus === "") {
    await syncReconcileFields(
      order._id,
      "pending",
      `vnpay_transaction_status=${txnStatus || "empty"}`,
      now
    );
    return {
      ok: false,
      status: "pending",
      message: "Giao dịch chưa được VNPay ghi nhận thanh toán. Vui lòng thử lại sau ít phút!",
      order: await refreshOrder(order._id),
    };
  }

  // Các trạng thái còn lại (02 thất bại, 04 hoàn trả, 06/07/09...) coi như không thành công.
  if (order.status === "pending") {
    try {
      await TopupOrder.updateOne(
        { _id: order._id, status: "pending" },
        {
          $set: {
            status: "failed",
            vnpResponseCode: txnStatus,
            vnpTransactionNo: result.transactionNo || "",
            vnpBankCode: result.bankCode || "",
            vnpPayDate: result.payDate || "",
            reconcileStatus: "failed",
            lastReconciledAt: now,
            reconcileNote: `vnpay_transaction_status=${txnStatus}`,
          },
        }
      );
    } catch (error) {
      console.error("[topup-reconcile] Không cập nhật được trạng thái thất bại:", error.message);
    }
  } else {
    await syncReconcileFields(
      order._id,
      "failed",
      `vnpay_transaction_status=${txnStatus}`,
      now
    );
  }

  return {
    ok: false,
    status: "failed",
    message: "VNPay xác nhận giao dịch không thành công.",
    order: await refreshOrder(order._id),
  };
};

/**
 * Đối soát hàng loạt đơn đang `pending` (dùng cho admin hoặc job định kỳ).
 * `createdBefore`: chỉ quét các đơn tạo trước mốc thời gian này.
 */
export const reconcilePendingTopupOrders = async ({
  now = new Date(),
  limit = 20,
  olderThanMinutes = 0,
  ipAddr,
  fetchImpl,
} = {}) => {
  const current = now instanceof Date ? now : new Date(now);
  const maxItems = Math.min(Math.max(Math.floor(Number(limit) || 20), 1), 100);
  const filter = { status: "pending" };
  const minutes = Number(olderThanMinutes);
  if (Number.isFinite(minutes) && minutes > 0) {
    filter.createdAt = { $lte: new Date(current.getTime() - minutes * 60 * 1000) };
  }

  const orders = await TopupOrder.find(filter)
    .sort({ createdAt: 1, _id: 1 })
    .limit(maxItems)
    .lean();

  const summary = {
    checked: 0,
    paid: 0,
    credited: 0,
    failed: 0,
    pending: 0,
    flagged: 0,
    errors: 0,
    results: [],
  };

  for (const order of orders) {
    const outcome = await reconcileTopupOrder(order, {
      now: current,
      ipAddr,
      fetchImpl,
    });
    summary.checked += 1;
    if (outcome.status === "paid") {
      summary.paid += 1;
      if (outcome.credited) summary.credited += 1;
    } else if (outcome.status === "failed") {
      summary.failed += 1;
    } else if (outcome.status === "pending") {
      summary.pending += 1;
    } else if (outcome.status === "amount_mismatch") {
      summary.flagged += 1;
    } else {
      summary.errors += 1;
    }
    summary.results.push({
      orderId: `${order._id}`,
      txnRef: order.txnRef,
      status: outcome.status,
      credited: Boolean(outcome.credited),
      message: outcome.message || "",
    });
  }

  return summary;
};

/**
 * Hủy các đơn nạp `pending` đã quá hạn thanh toán.
 * Trước khi hủy, thử đối soát VNPay (nếu được cấu hình) để không bỏ sót đơn
 * khách đã thanh toán nhưng IPN/return chưa về.
 */
export const expireUnpaidTopupOrders = async ({
  now = new Date(),
  expireMinutes,
  limit = 100,
  reconcile = true,
  ipAddr,
  fetchImpl,
} = {}) => {
  const current = now instanceof Date ? now : new Date(now);
  const cutoff = getPendingExpireCutoff(current, expireMinutes);
  const maxItems = Math.min(Math.max(Math.floor(Number(limit) || 100), 1), 500);

  const orders = await TopupOrder.find({
    status: "pending",
    $or: [
      { expiresAt: { $lte: current } },
      { expiresAt: null, createdAt: { $lte: cutoff } },
    ],
  })
    .sort({ createdAt: 1, _id: 1 })
    .limit(maxItems)
    .lean();

  const summary = {
    checked: 0,
    cancelled: 0,
    recovered: 0,
    flagged: 0,
    failed: 0,
    skipped: 0,
  };

  for (const order of orders) {
    if (reconcile && isVnpayQueryConfigured()) {
      summary.checked += 1;
      const outcome = await reconcileTopupOrder(order, {
        now: current,
        ipAddr,
        fetchImpl,
      });
      if (outcome.status === "paid") {
        summary.recovered += 1;
        continue;
      }
      // Lệch tiền cần admin xem xét thủ công, không tự hủy.
      if (outcome.status === "amount_mismatch") {
        summary.flagged += 1;
        continue;
      }
      if (outcome.status === "failed") {
        summary.failed += 1;
        continue;
      }
    }

    const cancelled = await TopupOrder.findOneAndUpdate(
      { _id: order._id, status: "pending" },
      {
        $set: {
          status: "cancelled",
          cancelledAt: current,
          cancelReason: "expired",
        },
      },
      { new: true }
    ).lean();

    if (!cancelled) {
      summary.skipped += 1;
      continue;
    }

    summary.cancelled += 1;
    await createNotification({
      companyId: cancelled.companyId,
      type: "topup_cancelled",
      title: "Đơn nạp credit đã hết hạn thanh toán",
      message:
        `Đơn nạp ${cancelled.credits} credit (${Number(cancelled.amountVnd).toLocaleString("vi-VN")}đ) ` +
        `đã quá thời gian thanh toán và bị hủy tự động. Nếu bạn đã thanh toán, hãy bấm "Kiểm tra thanh toán" ` +
        `trong lịch sử đơn nạp hoặc liên hệ bộ phận hỗ trợ.`,
      meta: {
        orderId: `${cancelled._id}`,
        credits: cancelled.credits,
        amountVnd: cancelled.amountVnd,
      },
    });
  }

  return summary;
};
