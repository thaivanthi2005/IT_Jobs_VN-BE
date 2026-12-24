import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ADMIN_ROLES,
  ADMIN_PERMISSIONS,
  getAdminPermissions,
  hasAdminPermission,
  getAdminRoleLabel,
} from "../config/admin.js";
import {
  isValidId,
  parsePagination,
  normalizePage,
  escapeSearch,
  parseOptionalDate,
  getVietnamDayStart,
  getVietnamMonthStart,
  formatVietnamDateKey,
  toAdminOrderDto,
  toAdminTransactionDto,
} from "../controller/admin.helpers.js";

test("RBAC quản trị: mỗi role có đúng tập quyền, role lạ không có quyền", () => {
  const P = ADMIN_PERMISSIONS;
  assert.deepEqual(ADMIN_ROLES, ["super_admin", "admin", "moderator", "accountant"]);

  assert.equal(getAdminPermissions("super_admin").length, Object.values(P).length);
  assert.equal(getAdminPermissions("admin").length, Object.values(P).length);

  assert.equal(hasAdminPermission("moderator", P.JOBS_MODERATE), true);
  assert.equal(hasAdminPermission("moderator", P.JOBS_READ), true);
  assert.equal(hasAdminPermission("moderator", P.CREDITS_REFUND), false);
  assert.equal(hasAdminPermission("moderator", P.ACCOUNTS_MANAGE), false);
  assert.equal(hasAdminPermission("moderator", P.ORDERS_RECONCILE), false);
  assert.equal(hasAdminPermission("moderator", P.AUDIT_READ), false);

  assert.equal(hasAdminPermission("accountant", P.ORDERS_RECONCILE), true);
  assert.equal(hasAdminPermission("accountant", P.CREDITS_REFUND), true);
  assert.equal(hasAdminPermission("accountant", P.CREDITS_READ), true);
  assert.equal(hasAdminPermission("accountant", P.JOBS_MODERATE), false);
  assert.equal(hasAdminPermission("accountant", P.ACCOUNTS_MANAGE), false);
  assert.equal(hasAdminPermission("accountant", P.AUDIT_READ), false);

  assert.deepEqual(getAdminPermissions("hacker"), []);
  assert.deepEqual(getAdminPermissions(undefined), []);
  assert.equal(hasAdminPermission("hacker", P.DASHBOARD_VIEW), false);
  assert.equal(hasAdminPermission("super_admin", ""), false);
  assert.equal(getAdminRoleLabel("accountant"), "Kế toán");
  assert.equal(getAdminRoleLabel("custom"), "custom");
});

test("parsePagination: mặc định, chặn trần và chuẩn hoá giá trị lỗi", () => {
  assert.deepEqual(parsePagination({}), { page: 1, limitItems: 20 });
  assert.deepEqual(parsePagination({ page: "3", limitItems: "50" }), { page: 3, limitItems: 50 });
  assert.deepEqual(parsePagination({ page: "0", limitItems: "999" }), { page: 1, limitItems: 100 });
  assert.deepEqual(parsePagination({ page: "abc", limitItems: "-5" }), { page: 1, limitItems: 20 });
  assert.deepEqual(parsePagination({ limit: "7" }, { defaultLimit: 10, maxLimit: 30 }), {
    page: 1,
    limitItems: 7,
  });
  assert.equal(normalizePage(5, 2), 2);
  assert.equal(normalizePage(1, 0), 1);
});

test("isValidId và parseOptionalDate xử lý dữ liệu không hợp lệ an toàn", () => {
  assert.equal(isValidId("64b000000000000000000001"), true);
  assert.equal(isValidId("not-an-id"), false);
  assert.equal(isValidId(""), false);
  assert.equal(isValidId(null), false);

  assert.equal(parseOptionalDate(""), null);
  assert.equal(parseOptionalDate("không-phải-ngày"), null);
  assert.equal(parseOptionalDate("2026-06-01").toISOString(), "2026-06-01T00:00:00.000Z");
});

test("mốc ngày/tháng theo giờ Việt Nam (GMT+7) không phụ thuộc TZ máy chủ", () => {
  // 18:30 UTC ngày 01/06 = 01:30 ngày 02/06 giờ Việt Nam
  const instant = new Date("2026-06-01T18:30:00.000Z");
  assert.equal(formatVietnamDateKey(instant), "2026-06-02");
  assert.equal(getVietnamDayStart(instant).toISOString(), "2026-06-01T17:00:00.000Z");
  assert.equal(getVietnamMonthStart(instant).toISOString(), "2026-05-31T17:00:00.000Z");
  assert.equal(formatVietnamDateKey(new Date("2026-05-31T16:59:59.000Z")), "2026-05-31");
});

test("escapeSearch thoát ký tự regex và trả null với chuỗi rỗng", () => {
  assert.equal(escapeSearch(""), null);
  assert.equal(escapeSearch("   "), null);
  const regex = escapeSearch("a.b[c](d)");
  assert.equal(regex.test("a.b[c](d)"), true);
  assert.equal(regex.test("axb[c](d)"), false);
});

test("DTO quản trị làm sạch HTML và giữ đúng số liệu đơn nạp / sổ cái", () => {
  const order = toAdminOrderDto(
    {
      _id: "64b000000000000000000001",
      companyId: "64b000000000000000000002",
      packId: "pack_199",
      packName: "Gói Chuyên Nghiệp",
      credits: 220,
      amountVnd: 199000,
      status: "paid",
      txnRef: "64b000000000000000000001",
      reconcileStatus: "matched",
      paidAt: new Date("2026-06-01T03:00:00.000Z"),
      createdAt: new Date("2026-06-01T02:50:00.000Z"),
    },
    { companyName: "<b>Công ty X</b>", email: "x@example.com" }
  );
  assert.equal(order.id, "64b000000000000000000001");
  assert.equal(order.companyName, "Công ty X");
  assert.equal(order.amountVnd, 199000);
  assert.equal(order.status, "paid");
  assert.equal(order.reconcileStatus, "matched");

  const incoming = toAdminTransactionDto(
    {
      _id: "64b000000000000000000003",
      companyId: "64b000000000000000000002",
      type: "admin_refund",
      direction: "in",
      amount: 120,
      balanceAfter: 420,
      description: "Cộng bù <script>alert(1)</script>",
      meta: { jobId: "job-1" },
      createdAt: new Date("2026-06-01T03:00:00.000Z"),
    },
    { companyName: "Công ty Y", email: "y@example.com" }
  );
  assert.equal(incoming.signedAmount, 120);
  assert.equal(incoming.balanceAfter, 420);
  assert.equal(incoming.jobId, "job-1");
  assert.ok(!incoming.description.includes("<script>"));
  assert.equal(incoming.companyName, "Công ty Y");

  const outgoing = toAdminTransactionDto({
    _id: "64b000000000000000000004",
    companyId: "c",
    type: "job_post",
    direction: "out",
    amount: 49,
    balanceAfter: 371,
    description: "Đăng tin",
  });
  assert.equal(outgoing.signedAmount, -49);
  assert.equal(outgoing.companyName, "");
});
