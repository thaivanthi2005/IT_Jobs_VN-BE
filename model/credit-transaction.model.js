import mongoose from "mongoose";

export const CREDIT_TRANSACTION_TYPES = [
  "topup", // nạp credit qua VNPay
  "job_post", // trả credit để đăng tin
  "job_post_refund", // hoàn lại khi lưu tin thất bại (rollback kỹ thuật)
  "boost_daily", // đẩy tin theo ngày (trừ từng ngày)
  "boost_prepaid", // đẩy tin trả trước
  "boost_refund", // hoàn 50% giá trị ngày chưa dùng khi gỡ đẩy trả trước
  "admin_refund", // quản trị viên cấp/hoàn credit thủ công (có lý do, ghi audit)
];

/**
 * Sổ cái credit (append-only). Mỗi lần số dư thay đổi đều có 1 dòng ở đây.
 * `idempotencyKey` unique (sparse) chống ghi trùng khi VNPay gọi return + IPN
 * cùng lúc hoặc cron chạy lặp.
 */
const schema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, index: true },
    type: { type: String, enum: CREDIT_TRANSACTION_TYPES, required: true },
    amount: { type: Number, required: true, min: 0 },
    direction: { type: String, enum: ["in", "out"], required: true },
    balanceAfter: { type: Number, required: true },
    description: { type: String, default: "" },
    idempotencyKey: { type: String },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

schema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
schema.index({ companyId: 1, createdAt: -1, _id: -1 });

const CreditTransaction = mongoose.model(
  "CreditTransaction",
  schema,
  "credit-transactions"
);

export default CreditTransaction;
