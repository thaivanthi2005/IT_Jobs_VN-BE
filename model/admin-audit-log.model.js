import mongoose from "mongoose";

/**
 * Nhật ký thao tác quản trị (append-only): khóa tài khoản, gỡ/khôi phục tin,
 * đối soát đơn nạp, cấp credit thủ công... Giúp truy vết khi có khiếu nại.
 */
const schema = new mongoose.Schema(
  {
    adminId: { type: String, required: true, index: true },
    adminEmail: { type: String, default: "" },
    adminRole: { type: String, default: "" },
    action: { type: String, required: true, index: true },
    targetType: { type: String, default: "" },
    targetId: { type: String, default: "" },
    description: { type: String, default: "" },
    metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

schema.index({ createdAt: -1, _id: -1 });

const AdminAuditLog = mongoose.model("AdminAuditLog", schema, "admin-audit-logs");

export default AdminAuditLog;
