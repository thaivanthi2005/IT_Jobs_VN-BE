import mongoose from "mongoose";

/**
 * Ví credit của nhà tuyển dụng. Mỗi công ty có đúng 1 ví.
 * Số dư chỉ được cập nhật bằng toán tử nguyên tử ($inc + điều kiện $gte khi trừ)
 * để không bao giờ âm.
 */
const schema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, unique: true },
    balance: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

const CreditWallet = mongoose.model("CreditWallet", schema, "credit-wallets");

export default CreditWallet;
