import mongoose from "mongoose";

export const TOPUP_ORDER_STATUSES = ["pending", "paid", "failed", "cancelled"];

/**
 * Đơn nạp credit qua VNPay.
 * `txnRef` = `_id` của đơn (hex 24 ký tự) và là `vnp_TxnRef` gửi sang VNPay.
 * Khi VNPay xác nhận thành công, đơn được chuyển `pending -> paid` bằng
 * findOneAndUpdate có điều kiện để chỉ cộng credit đúng 1 lần.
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
    paidAt: { type: Date, default: null },
  },
  { timestamps: true }
);

schema.index({ companyId: 1, createdAt: -1 });

const TopupOrder = mongoose.model("TopupOrder", schema, "topup-orders");

export default TopupOrder;
