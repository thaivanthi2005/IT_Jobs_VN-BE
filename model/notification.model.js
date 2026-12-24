import mongoose from "mongoose";

/** Thông báo trong ứng dụng gửi tới nhà tuyển dụng (vd: dừng đẩy tin vì hết credit). */
const schema = new mongoose.Schema(
  {
    companyId: { type: String, required: true, index: true },
    type: { type: String, default: "system" },
    title: { type: String, default: "" },
    message: { type: String, default: "" },
    jobId: { type: String, default: null },
    read: { type: Boolean, default: false, index: true },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

schema.index({ companyId: 1, createdAt: -1, _id: -1 });

const Notification = mongoose.model("Notification", schema, "notifications");

export default Notification;
