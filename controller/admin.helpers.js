import mongoose from "mongoose";
import { escapeRegex } from "../helper/recruitment.helper.js";
import { sanitizePlainText } from "../helper/sanitize.helper.js";
import { normalizeIpAddr } from "../helper/vnpay.helper.js";

export const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

export const parsePagination = (query = {}, { defaultLimit = 20, maxLimit = 100 } = {}) => {
  let limitItems = defaultLimit;
  const requested = parseInt(`${query.limitItems ?? query.limit ?? ""}`, 10);
  if (Number.isFinite(requested) && requested > 0) {
    limitItems = Math.min(requested, maxLimit);
  }
  let page = parseInt(`${query.page ?? ""}`, 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  return { page, limitItems };
};

export const normalizePage = (page, totalPage) => {
  if (totalPage > 0 && page > totalPage) return totalPage;
  return page;
};

export const toObjectIdStrings = (ids = []) =>
  ids.map((id) => `${id}`).filter(isValidId);

export const escapeSearch = (value, maxLength = 100) => {
  const cleaned = sanitizePlainText(value, maxLength).trim();
  return cleaned ? new RegExp(escapeRegex(cleaned), "i") : null;
};

export const parseOptionalDate = (value) => {
  if (!value) return null;
  const date = new Date(`${value}`);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const getClientIp = (req) => {
  const forwarded = req.headers?.["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip = raw?.split(",")[0]?.trim() || req.ip || req.socket?.remoteAddress || "127.0.0.1";
  return normalizeIpAddr(ip);
};

const VN_TZ_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Mốc đầu ngày theo giờ Việt Nam (GMT+7). */
export const getVietnamDayStart = (date = new Date()) => {
  const d = new Date(new Date(date).getTime() + VN_TZ_OFFSET_MS);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - VN_TZ_OFFSET_MS
  );
};

/** Mốc đầu tháng theo giờ Việt Nam (GMT+7). */
export const getVietnamMonthStart = (date = new Date()) => {
  const d = new Date(new Date(date).getTime() + VN_TZ_OFFSET_MS);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - VN_TZ_OFFSET_MS
  );
};

export const formatVietnamDateKey = (date = new Date()) => {
  const d = new Date(new Date(date).getTime() + VN_TZ_OFFSET_MS);
  const pad = (n) => `${n}`.padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

export const toAdminOrderDto = (order, company = null) => ({
  id: `${order._id}`,
  companyId: `${order.companyId}`,
  companyName: sanitizePlainText(company?.companyName || "", 200),
  companyEmail: company?.email || "",
  packId: order.packId,
  packName: order.packName || "",
  credits: Number(order.credits) || 0,
  amountVnd: Number(order.amountVnd) || 0,
  status: order.status,
  txnRef: order.txnRef,
  vnpTransactionNo: order.vnpTransactionNo || "",
  vnpResponseCode: order.vnpResponseCode || "",
  vnpBankCode: order.vnpBankCode || "",
  vnpCreateDate: order.vnpCreateDate || "",
  vnpPayDate: order.vnpPayDate || "",
  paidAt: order.paidAt || null,
  expiresAt: order.expiresAt || null,
  cancelledAt: order.cancelledAt || null,
  cancelReason: order.cancelReason || "",
  reconcileStatus: order.reconcileStatus || "unchecked",
  lastReconciledAt: order.lastReconciledAt || null,
  reconcileNote: order.reconcileNote || "",
  createdAt: order.createdAt,
  updatedAt: order.updatedAt,
});

export const toAdminTransactionDto = (item, company = null) => ({
  id: `${item._id}`,
  companyId: `${item.companyId}`,
  companyName: sanitizePlainText(company?.companyName || "", 200),
  companyEmail: company?.email || "",
  type: item.type,
  direction: item.direction,
  amount: Number(item.amount) || 0,
  signedAmount: item.direction === "in" ? Number(item.amount) || 0 : -(Number(item.amount) || 0),
  balanceAfter: Number(item.balanceAfter) || 0,
  description: sanitizePlainText(item.description || "", 400),
  jobId: item.meta?.jobId || null,
  orderId: item.meta?.orderId || null,
  meta: item.meta || {},
  createdAt: item.createdAt,
});
