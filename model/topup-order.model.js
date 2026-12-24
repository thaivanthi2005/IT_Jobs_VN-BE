import mongoose from "mongoose";

export const TOPUP_ORDER_STATUSES = ["pending", "paid", "failed", "cancelled"];

/** Kết quả đối soát gần nhất với VNPay (QueryDR). */
export const TOPUP_RECONCILE_STATUSES = [
  "unchecked",
  "matched",
  "pending",
  "failed",
  "amount_mismatch",
  "not_found",
  "query_error",
];

/**
 * Đơn nạp credit qua VNPay.
 * `txnRef` = `_id` của đơn (hex 24 ký tự) và là `vnp_TxnRef` gửi sang VNPay.
 * Khi VNPay xác nhận thành công, đơn được chuyển `pending -> paid` bằng
 * findOneAndUpdate có điều kiện để chỉ cộng credit đúng 1 lần.
 *
 * Đơn `pending` quá `expiresAt` sẽ được cron tự động hủy (`cancelled`).
 * Nếu VNPay xác nhận thanh toán muộn (qua IPN hoặc đối soát QueryDR) thì đơn
 * `cancelled`/`failed` vẫn được chuyển sang `paid` và cộng credit idempotent.
 */
const schema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, index: true },
    packId: { type: String, required: true },
    packName: { type: String, default: "" },
    credits: { type: Number, required: true },
    amountVnd: { type: Number, required: true },
    status: {
      type: String,
      enum: TOPUP_ORDER_STATUSES,
      default: "pending",
      index: true,
    },
    txnRef: { type: String, required: true, unique: true },
    vnpTransactionNo: { type: String, default: "" },
    vnpResponseCode: { type: String, default: "" },
    vnpBankCode: { type: String, default: "" },
    // Chuỗi yyyyMMddHHmmss (GMT+7) đã gửi sang VNPay khi tạo URL thanh toán.
    vnpCreateDate: { type: String, default: "" },
    vnpPayDate: { type: String, default: "" },
    paidAt: { type: Date, default: null },
    // Hạn thanh toán của đơn pending; quá hạn sẽ bị cron hủy.
    expiresAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: "" },
    // Kết quả đối soát VNPay gần nhất.
    reconcileStatus: {
      type: String,
      enum: TOPUP_RECONCILE_STATUSES,
      default: "unchecked",
    },
    lastReconciledAt: { type: Date, default: null },
    reconcileNote: { type: String, default: "" },
  },
  { timestamps: true }
);

schema.index({ companyId: 1, createdAt: -1 });
schema.index({ companyId: 1, status: 1, createdAt: -1 });
schema.index({ status: 1, expiresAt: 1 });

const TopupOrder = mongoose.model("TopupOrder", schema, "topup-orders");

export default TopupOrder;
