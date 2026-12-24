/**
 * Phân quyền (RBAC) cho khu vực quản trị.
 *
 * Tài khoản quản trị nằm ở collection RIÊNG (`accounts-admin`), không dùng
 * chung với ứng viên / nhà tuyển dụng. Token quản trị có `role: "admin"` nên
 * không thể gọi API ứng viên/công ty và ngược lại.
 *
 * Mỗi role có một tập quyền cố định; middleware `requirePermission` kiểm tra
 * quyền ở từng route nên kể cả khi FE ẩn nút, API vẫn không thể bị lạm dụng.
 */

export const ADMIN_ROLES = ["super_admin", "admin", "moderator", "accountant"];

export const ADMIN_ROLE_LABELS = {
  super_admin: "Quản trị tối cao",
  admin: "Quản trị viên",
  moderator: "Kiểm duyệt viên",
  accountant: "Kế toán",
};

export const ADMIN_PERMISSIONS = {
  DASHBOARD_VIEW: "dashboard:view",
  ACCOUNTS_READ: "accounts:read",
  ACCOUNTS_MANAGE: "accounts:manage",
  JOBS_READ: "jobs:read",
  JOBS_MODERATE: "jobs:moderate",
  ORDERS_READ: "orders:read",
  ORDERS_RECONCILE: "orders:reconcile",
  CREDITS_READ: "credits:read",
  CREDITS_REFUND: "credits:refund",
  AUDIT_READ: "audit:read",
};

const P = ADMIN_PERMISSIONS;

/** Quyền của từng role. */
export const ADMIN_ROLE_PERMISSIONS = {
  super_admin: Object.values(P),
  admin: Object.values(P),
  moderator: [
    P.DASHBOARD_VIEW,
    P.ACCOUNTS_READ,
    P.JOBS_READ,
    P.JOBS_MODERATE,
    P.ORDERS_READ,
    P.CREDITS_READ,
  ],
  accountant: [
    P.DASHBOARD_VIEW,
    P.ACCOUNTS_READ,
    P.JOBS_READ,
    P.ORDERS_READ,
    P.ORDERS_RECONCILE,
    P.CREDITS_READ,
    P.CREDITS_REFUND,
  ],
};

export const getAdminPermissions = (role) =>
  ADMIN_ROLE_PERMISSIONS[`${role ?? ""}`] || [];

export const hasAdminPermission = (role, permission) =>
  Boolean(permission) && getAdminPermissions(role).includes(permission);

export const getAdminRoleLabel = (role) => ADMIN_ROLE_LABELS[`${role ?? ""}`] || `${role || "admin"}`;
