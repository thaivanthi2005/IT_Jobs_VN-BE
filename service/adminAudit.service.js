import AdminAuditLog from "../model/admin-audit-log.model.js";

/**
 * Ghi nhật ký thao tác quản trị. Không bao giờ throw để không làm hỏng nghiệp vụ
 * chính; nếu ghi log lỗi chỉ in cảnh báo.
 */
export const writeAdminAudit = async ({
  admin,
  action,
  targetType = "",
  targetId = "",
  description = "",
  metadata = {},
}) => {
  try {
    if (!admin?.id && !admin?._id) return null;
    return await AdminAuditLog.create({
      adminId: `${admin.id ?? admin._id}`,
      adminEmail: `${admin.email || ""}`,
      adminRole: `${admin.role || ""}`,
      action: `${action || "unknown"}`,
      targetType: `${targetType || ""}`,
      targetId: `${targetId || ""}`,
      description: `${description || ""}`.slice(0, 500),
      metadata: metadata && typeof metadata === "object" ? metadata : {},
    });
  } catch (error) {
    console.error("[admin-audit]", error.message);
    return null;
  }
};
