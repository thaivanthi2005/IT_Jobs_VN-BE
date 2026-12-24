import mongoose from "mongoose";
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from "../config/currency.js";

const schema = new mongoose.Schema(
  {
    companyId: String,
    title: String,
    salaryMin: Number,
    salaryMax: Number,
    currency: { type: String, enum: SUPPORTED_CURRENCIES, default: DEFAULT_CURRENCY },
    position: String,
    workingForm: String,
    technologies: Array,
    description: String,
    images: Array,

    /* ===== Vòng đời tin & phí đăng tin ===== */
    // "removed" = nhà tuyển dụng gỡ tin (ẩn khỏi công khai, giữ dữ liệu, không xoá cứng).
    status: {
      type: String,
      enum: ["active", "removed", "expired"],
      default: "active",
      index: true,
    },
    durationDays: { type: Number, default: 30 },
    postingCredits: { type: Number, default: 0 },
    expiresAt: { type: Date, default: null, index: true },
    removedAt: { type: Date, default: null },
    /* Ai gỡ tin: "company" (nhà tuyển dụng tự gỡ, có thể hoàn 50% boost trả
       trước) hoặc "admin" (vi phạm, KHÔNG hoàn bất kỳ credit nào). */
    removedBy: {
      type: String,
      enum: ["", "company", "admin"],
      default: "",
    },
    removalReason: { type: String, default: "" },
    moderatedBy: { type: String, default: "" },
    moderatedAt: { type: Date, default: null },

    /* ===== Đẩy tin lên TOP ===== */
    // none | daily (trừ 15 credit/ngày) | prepaid (trả trước 7/30 ngày)
    boostMode: {
      type: String,
      enum: ["none", "daily", "prepaid"],
      default: "none",
    },
    boostStartedAt: { type: Date, default: null },
    boostUntil: { type: Date, default: null, index: true },
    boostPackageDays: { type: Number, default: 0 },
    boostCreditsPaid: { type: Number, default: 0 },
    autoRenewBoost: { type: Boolean, default: false },
    lastBoostChargeAt: { type: Date, default: null },
    // Tăng mỗi lần bắt đầu/claim trừ tiền đẩy tin; dùng làm idempotencyKey của sổ cái.
    boostChargeSeq: { type: Number, default: 0 },

    /* ===== Chống gửi trùng email/thông báo sắp hết hạn ===== */
    expiryNotifiedAt: { type: Date, default: null },
    boostExpiryNotifiedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

const Job = mongoose.model("Job", schema, "jobs");

export default Job;
