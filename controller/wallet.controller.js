import mongoose from "mongoose";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import TopupOrder, { TOPUP_ORDER_STATUSES } from "../model/topup-order.model.js";
import Notification from "../model/notification.model.js";
import {
  TOPUP_PACKS,
  TOPUP_PACK_MAP,
  POSTING_PACKAGES,
  BOOST_PACKAGE_LIST,
  BOOST_REFUND_PERCENT,
  DAILY_BOOST_CREDITS,
  CREDIT_VALUE_VND,
} from "../config/credits.js";
import {
  createPaymentUrl,
  isVnpayConfigured,
  verifyVnpayParams,
  normalizeIpAddr,
  formatVnpayDate,
} from "../helper/vnpay.helper.js";
import { completeTopupOrder, getWalletBalance } from "../service/credit.service.js";
import {
  getPendingExpireMinutes,
  reconcileTopupOrder,
} from "../service/topupOrder.service.js";
import {
  isEmailConfigured,
  sendTopupReceiptEmail,
} from "../service/email.service.js";

const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const getClientIp = (req) => {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip = raw?.split(",")[0]?.trim() || req.ip || req.socket?.remoteAddress || "127.0.0.1";
  return normalizeIpAddr(ip);
};

const getFrontendUrl = () =>
  `${process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:3000"}`.replace(/\/+$/, "");

const toTopupOrderDto = (item) => ({
  id: `${item._id}`,
  txnRef: item.txnRef,
  packId: item.packId,
  packName: item.packName || "",
  credits: item.credits,
  amountVnd: item.amountVnd,
  status: item.status,
  vnpTransactionNo: item.vnpTransactionNo || "",
  vnpResponseCode: item.vnpResponseCode || "",
  vnpBankCode: item.vnpBankCode || "",
  paidAt: item.paidAt || null,
  cancelledAt: item.cancelledAt || null,
  cancelReason: item.cancelReason || "",
  expiresAt: item.expiresAt || null,
  reconcileStatus: item.reconcileStatus || "unchecked",
  lastReconciledAt: item.lastReconciledAt || null,
  reconcileNote: item.reconcileNote || "",
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

const redirectTopupResult = (res, params) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      query.set(key, `${value}`);
    }
  }
  const suffix = query.toString();
  res.redirect(302, `${getFrontendUrl()}/company-manage/wallet${suffix ? `?${suffix}` : ""}`);
};

/** [GET] /company/wallet — số dư + bảng giá để FE hiển thị. */
export const getWallet = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const [wallet, unreadNotifications] = await Promise.all([
      CreditWallet.findOne({ companyId }).lean(),
      Notification.countDocuments({ companyId, read: false }),
    ]);

    res.json({
      code: "success",
      message: "Thành công!",
      wallet: {
        balance: Number(wallet?.balance || 0),
        updatedAt: wallet?.updatedAt || null,
      },
      unreadNotifications,
      pricing: {
        creditValueVnd: CREDIT_VALUE_VND,
        packs: TOPUP_PACKS,
        postingPackages: Object.values(POSTING_PACKAGES),
        boostPackages: BOOST_PACKAGE_LIST,
        dailyBoostCredits: DAILY_BOOST_CREDITS,
        refundPercent: BOOST_REFUND_PERCENT,
      },
    });
  } catch (error) {
    console.error("[wallet-get]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy thông tin ví credit. Vui lòng thử lại!",
    });
  }
};

/** [POST] /company/wallet/topup — tạo đơn nạp và trả URL thanh toán VNPay. */
export const createTopup = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const pack = TOPUP_PACK_MAP[`${req.body?.packId ?? ""}`];
    if (!pack) {
      res.json({ code: "error", message: "Gói nạp credit không hợp lệ!" });
      return;
    }

    if (!isVnpayConfigured()) {
      res.json({
        code: "error",
        message:
          "Cổng thanh toán VNPay chưa được cấu hình (VNP_TMN_CODE, VNP_HASH_SECRET, VNP_URL, VNP_RETURN_URL).",
      });
      return;
    }

    const orderId = new mongoose.Types.ObjectId();
    const txnRef = orderId.toString();
    const now = new Date();
    // Lưu lại đúng vnp_CreateDate đã ký để QueryDR đối soát về sau.
    const vnpCreateDate = formatVnpayDate(now);
    const expiresAt = new Date(now.getTime() + getPendingExpireMinutes() * 60 * 1000);
    // Nội dung không dấu để VNPay và ngân hàng hiển thị ổn định.
    const orderInfo = `Nap ${pack.credits} credit goi ${pack.id} DH ${txnRef}`;

    let paymentUrl;
    try {
      paymentUrl = createPaymentUrl({
        orderId: txnRef,
        amountVnd: pack.priceVnd,
        ipAddr: getClientIp(req),
        orderInfo,
        createDate: now,
      });
    } catch (error) {
      console.error("[wallet-topup-url]", error.message);
      res.json({
        code: "error",
        message:
          error.code === "VNPAY_NOT_CONFIGURED"
            ? "Cổng thanh toán VNPay chưa được cấu hình đầy đủ!"
            : "Không thể tạo liên kết thanh toán VNPay. Vui lòng thử lại!",
      });
      return;
    }

    const order = await TopupOrder.create({
      _id: orderId,
      companyId,
      packId: pack.id,
      packName: pack.name,
      credits: pack.credits,
      amountVnd: pack.priceVnd,
      status: "pending",
      txnRef,
      vnpCreateDate,
      expiresAt,
    });

    res.json({
      code: "success",
      message: "Đã tạo yêu cầu nạp credit. Vui lòng hoàn tất thanh toán trên VNPay!",
      paymentUrl,
      order: toTopupOrderDto(order),
    });
  } catch (error) {
    console.error("[wallet-topup]", error.message);
    res.json({
      code: "error",
      message: "Không thể tạo đơn nạp credit. Vui lòng thử lại!",
    });
  }
};

/** [GET] /company/wallet/orders — lịch sử đơn nạp credit của công ty. */
export const listOrders = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    let limitItems = 10;
    const requestedLimit = parseInt(`${req.query.limitItems ?? ""}`, 10);
    if (Number.isFinite(requestedLimit) && requestedLimit > 0 && requestedLimit <= 50) {
      limitItems = requestedLimit;
    }
    let page = parseInt(`${req.query.page ?? ""}`, 10);
    if (!Number.isFinite(page) || page < 1) page = 1;

    const status = `${req.query.status ?? ""}`.trim();
    if (status && !TOPUP_ORDER_STATUSES.includes(status)) {
      res.json({ code: "error", message: "Trạng thái đơn nạp không hợp lệ!" });
      return;
    }

    const filter = { companyId };
    if (status) filter.status = status;

    const [totalRecord, wallet, statusAgg, summaryAgg] = await Promise.all([
      TopupOrder.countDocuments(filter),
      CreditWallet.findOne({ companyId }).lean(),
      TopupOrder.aggregate([
        { $match: { companyId } },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      TopupOrder.aggregate([
        { $match: { companyId, status: "paid" } },
        {
          $group: {
            _id: null,
            amountVnd: { $sum: "$amountVnd" },
            credits: { $sum: "$credits" },
          },
        },
      ]),
    ]);

    const totalPage = Math.ceil(totalRecord / limitItems);
    if (page > totalPage && totalPage !== 0) page = totalPage;
    const skip = (page - 1) * limitItems;

    const orders = await TopupOrder.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    const statusCounts = {
      all: 0,
      pending: 0,
      paid: 0,
      failed: 0,
      cancelled: 0,
    };
    for (const row of statusAgg) {
      if (row?._id in statusCounts) statusCounts[row._id] = row.count || 0;
      if (row?._id !== "all") statusCounts.all += row.count || 0;
    }

    res.json({
      code: "success",
      message: "Thành công!",
      balance: Number(wallet?.balance || 0),
      orders: orders.map(toTopupOrderDto),
      statusCounts,
      summary: {
        paidOrders: statusCounts.paid,
        paidAmountVnd: Number(summaryAgg[0]?.amountVnd || 0),
        paidCredits: Number(summaryAgg[0]?.credits || 0),
      },
      page,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[wallet-orders]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy lịch sử đơn nạp credit. Vui lòng thử lại!",
    });
  }
};

/** [GET] /company/wallet/orders/:id — chi tiết một đơn nạp (kèm giao dịch sổ cái). */
export const getOrder = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã đơn nạp không hợp lệ!" });
      return;
    }

    const order = await TopupOrder.findOne({ _id: id, companyId }).lean();
    if (!order) {
      res.json({ code: "error", message: "Không tìm thấy đơn nạp credit!" });
      return;
    }

    const transaction = await CreditTransaction.findOne({
      companyId,
      idempotencyKey: `topup:${order._id}`,
    }).lean();

    res.json({
      code: "success",
      message: "Thành công!",
      order: {
        ...toTopupOrderDto(order),
        transaction: transaction
          ? {
              id: `${transaction._id}`,
              type: transaction.type,
              amount: transaction.amount,
              balanceAfter: transaction.balanceAfter,
              description: transaction.description,
              createdAt: transaction.createdAt,
            }
          : null,
      },
    });
  } catch (error) {
    console.error("[wallet-order-detail]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy chi tiết đơn nạp credit. Vui lòng thử lại!",
    });
  }
};

/**
 * [POST] /company/wallet/orders/:id/reconcile — đối soát đơn với VNPay QueryDR.
 * Dành cho đơn khách báo đã thanh toán nhưng IPN/return chưa về.
 */
export const reconcileOrder = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã đơn nạp không hợp lệ!" });
      return;
    }

    const order = await TopupOrder.findOne({ _id: id, companyId }).lean();
    if (!order) {
      res.json({ code: "error", message: "Không tìm thấy đơn nạp credit!" });
      return;
    }

    const outcome = await reconcileTopupOrder(order, { ipAddr: getClientIp(req) });
    const fresh = outcome.order || order;
    const orderDto = toTopupOrderDto(fresh);

    if (outcome.status === "paid") {
      res.json({
        code: "success",
        message: outcome.message || "Đã xác nhận thanh toán với VNPay!",
        credited: Boolean(outcome.credited),
        alreadyPaid: Boolean(outcome.alreadyPaid),
        order: orderDto,
        balance:
          typeof outcome.balance === "number"
            ? outcome.balance
            : await getWalletBalance(companyId),
      });
      return;
    }

    res.json({
      code: "error",
      message: outcome.message || "Chưa thể xác nhận thanh toán với VNPay!",
      status: outcome.status || "query_error",
      order: orderDto,
    });
  } catch (error) {
    console.error("[wallet-order-reconcile]", error.message);
    res.json({
      code: "error",
      message: "Không thể đối soát đơn nạp lúc này. Vui lòng thử lại sau!",
    });
  }
};

/** [POST] /company/wallet/orders/:id/receipt — gửi lại email biên nhận đơn đã thanh toán. */
export const resendReceipt = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }
    const id = req.params.id;
    if (!isValidId(id)) {
      res.json({ code: "error", message: "Mã đơn nạp không hợp lệ!" });
      return;
    }

    const order = await TopupOrder.findOne({ _id: id, companyId }).lean();
    if (!order) {
      res.json({ code: "error", message: "Không tìm thấy đơn nạp credit!" });
      return;
    }
    if (order.status !== "paid") {
      res.json({
        code: "error",
        message: "Chỉ gửi được biên nhận cho đơn đã thanh toán thành công!",
      });
      return;
    }
    if (!isEmailConfigured()) {
      res.json({
        code: "error",
        message: "Hệ thống email chưa được cấu hình. Vui lòng liên hệ quản trị viên!",
      });
      return;
    }

    const balance = await getWalletBalance(companyId);
    const sent = await sendTopupReceiptEmail({ order, balance });
    if (!sent) {
      res.json({
        code: "error",
        message:
          "Không thể gửi email biên nhận. Vui lòng kiểm tra email công ty hoặc thử lại sau!",
      });
      return;
    }

    res.json({
      code: "success",
      message: "Đã gửi lại biên nhận nạp credit tới email công ty!",
    });
  } catch (error) {
    console.error("[wallet-order-receipt]", error.message);
    res.json({
      code: "error",
      message: "Không thể gửi email biên nhận. Vui lòng thử lại sau!",
    });
  }
};

/**
 * [GET] /company/wallet/vnpay-return — trình duyệt được VNPay chuyển hướng về đây.
 * Xác minh chữ ký, cộng credit (idempotent) rồi redirect về trang ví của FE.
 */
export const vnpayReturn = async (req, res) => {
  try {
    const result = verifyVnpayParams(req.query || {});
    if (!result.isValid) {
      redirectTopupResult(res, { topup: "failed", reason: "invalid_signature" });
      return;
    }

    const outcome = await completeTopupOrder({
      txnRef: result.txnRef,
      amountVnd: result.amountVnd,
      responseCode: result.responseCode,
      transactionNo: result.transactionNo,
      bankCode: result.bankCode,
      payDate: result.payDate,
    });

    if (outcome.ok) {
      redirectTopupResult(res, {
        topup: "success",
        orderId: outcome.order?._id ? `${outcome.order._id}` : "",
        credits: outcome.order?.credits,
        already: outcome.alreadyProcessed ? "1" : "0",
      });
      return;
    }

    redirectTopupResult(res, {
      topup: "failed",
      reason: outcome.reason || "payment_failed",
      code: result.responseCode || "",
      orderId: outcome.order?._id ? `${outcome.order._id}` : "",
    });
  } catch (error) {
    console.error("[vnpay-return]", error.message);
    redirectTopupResult(res, { topup: "failed", reason: "server_error" });
  }
};

/**
 * [GET] /company/wallet/vnpay-ipn — VNPay gọi server-to-server (cần URL public).
 * Luôn trả JSON theo chuẩn RspCode của VNPay.
 */
export const vnpayIpn = async (req, res) => {
  try {
    const result = verifyVnpayParams(req.query || {});
    if (!result.isValid) {
      res.json({ RspCode: "97", Message: "Invalid Checksum" });
      return;
    }

    const outcome = await completeTopupOrder({
      txnRef: result.txnRef,
      amountVnd: result.amountVnd,
      responseCode: result.responseCode,
      transactionNo: result.transactionNo,
      bankCode: result.bankCode,
      payDate: result.payDate,
    });

    if (outcome.reason === "order_not_found") {
      res.json({ RspCode: "01", Message: "Order not found" });
      return;
    }
    if (outcome.reason === "invalid_amount") {
      res.json({ RspCode: "04", Message: "Invalid Amount" });
      return;
    }
    if (outcome.reason === "payment_failed") {
      // Đã ghi nhận giao dịch thất bại; xác nhận đã nhận IPN.
      res.json({ RspCode: "00", Message: "Confirm Success" });
      return;
    }
    if (!outcome.ok) {
      res.json({ RspCode: "99", Message: "Unknown error" });
      return;
    }
    if (outcome.alreadyProcessed) {
      res.json({ RspCode: "02", Message: "Order already confirmed" });
      return;
    }
    res.json({ RspCode: "00", Message: "Confirm Success" });
  } catch (error) {
    console.error("[vnpay-ipn]", error.message);
    res.json({ RspCode: "99", Message: "Unknown error" });
  }
};

/** [GET] /company/wallet/transactions — lịch sử biến động credit. */
export const listTransactions = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    let limitItems = 20;
    const requestedLimit = parseInt(`${req.query.limitItems ?? ""}`, 10);
    if (Number.isFinite(requestedLimit) && requestedLimit > 0 && requestedLimit <= 50) {
      limitItems = requestedLimit;
    }
    let page = parseInt(`${req.query.page ?? ""}`, 10);
    if (!Number.isFinite(page) || page < 1) page = 1;

    const filter = { companyId };
    const [totalRecord, wallet] = await Promise.all([
      CreditTransaction.countDocuments(filter),
      CreditWallet.findOne({ companyId }).lean(),
    ]);
    const totalPage = Math.ceil(totalRecord / limitItems);
    if (page > totalPage && totalPage !== 0) page = totalPage;
    const skip = (page - 1) * limitItems;

    const transactions = await CreditTransaction.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    res.json({
      code: "success",
      message: "Thành công!",
      balance: Number(wallet?.balance || 0),
      transactions: transactions.map((item) => ({
        id: `${item._id}`,
        type: item.type,
        direction: item.direction,
        amount: item.amount,
        signedAmount: item.direction === "in" ? item.amount : -item.amount,
        balanceAfter: item.balanceAfter,
        description: item.description,
        jobId: item.meta?.jobId || null,
        createdAt: item.createdAt,
      })),
      page,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[wallet-transactions]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy lịch sử giao dịch credit. Vui lòng thử lại!",
    });
  }
};

/** [GET] /company/wallet/notifications — thông báo (vd: dừng đẩy tin do hết credit). */
export const listNotifications = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const [notifications, unreadCount] = await Promise.all([
      Notification.find({ companyId }).sort({ createdAt: -1, _id: -1 }).limit(30).lean(),
      Notification.countDocuments({ companyId, read: false }),
    ]);

    res.json({
      code: "success",
      message: "Thành công!",
      unreadCount,
      notifications: notifications.map((item) => ({
        id: `${item._id}`,
        type: item.type,
        title: item.title,
        message: item.message,
        jobId: item.jobId || null,
        read: Boolean(item.read),
        createdAt: item.createdAt,
      })),
    });
  } catch (error) {
    console.error("[wallet-notifications]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy thông báo. Vui lòng thử lại!",
    });
  }
};

/** [PATCH] /company/wallet/notifications/read-all */
export const markNotificationsRead = async (req, res) => {
  try {
    const companyId = req.account?.id;
    if (!isValidId(companyId)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    await Notification.updateMany(
      { companyId, read: false },
      { $set: { read: true } }
    );

    res.json({ code: "success", message: "Đã đánh dấu tất cả thông báo là đã đọc!" });
  } catch (error) {
    console.error("[wallet-notifications-read]", error.message);
    res.json({
      code: "error",
      message: "Không thể cập nhật thông báo. Vui lòng thử lại!",
    });
  }
};
