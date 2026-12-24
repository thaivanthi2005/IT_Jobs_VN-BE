import crypto from "node:crypto";

/**
 * Helper VNPay viết lại từ `D:\PROJECT\begin\helper\vnpay.js` nhưng chỉ dùng
 * `node:crypto` (BE dùng ESM, không cài qs/moment).
 *
 * Quy tắc ký của VNPay:
 *  - Sắp xếp tham số theo key tăng dần.
 *  - encodeURIComponent key và value, khoảng trắng đổi thành "+".
 *  - signData = "key1=value1&key2=value2&..." (đã encode).
 *  - vnp_SecureHash = HMAC-SHA512(signData, VNP_HASH_SECRET) dạng hex.
 */

const VNPAY_TZ_OFFSET_MS = 7 * 60 * 60 * 1000; // GMT+7 (Asia/Ho_Chi_Minh)

const encodeVnpay = (value) =>
  encodeURIComponent(`${value}`).replace(/%20/g, "+");

/** Định dạng YYYYMMDDHHmmss theo giờ Việt Nam, không phụ thuộc TZ của máy chủ. */
export const formatVnpayDate = (date = new Date()) => {
  const d = new Date(date.getTime() + VNPAY_TZ_OFFSET_MS);
  const pad = (n) => `${n}`.padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
};

/** Chuẩn hoá object tham số giống `sortObject` của helper gốc. */
export const sortObject = (obj = {}) => {
  const sorted = {};
  const keys = Object.keys(obj)
    .filter((key) => obj[key] !== undefined && obj[key] !== null && obj[key] !== "")
    .map((key) => encodeVnpay(key))
    .sort();

  // Cần map ngược key đã encode về key gốc để lấy value.
  const entries = new Map(
    Object.keys(obj)
      .filter((key) => obj[key] !== undefined && obj[key] !== null && obj[key] !== "")
      .map((key) => [encodeVnpay(key), obj[key]])
  );
  for (const encodedKey of keys) {
    sorted[encodedKey] = encodeVnpay(entries.get(encodedKey));
  }
  return sorted;
};

/** Chuỗi dữ liệu dùng để ký (đã encode, chưa có vnp_SecureHash). */
export const buildSignData = (params = {}) => {
  const sorted = sortObject(params);
  return Object.keys(sorted)
    .map((key) => `${key}=${sorted[key]}`)
    .join("&");
};

const sign = (signData, secretKey) =>
  crypto.createHmac("sha512", secretKey).update(Buffer.from(signData, "utf-8")).digest("hex");

const getConfig = (overrides = {}) => {
  const config = {
    tmnCode: overrides.tmnCode || process.env.VNP_TMN_CODE,
    hashSecret: overrides.hashSecret || process.env.VNP_HASH_SECRET,
    vnpUrl: overrides.vnpUrl || process.env.VNP_URL,
    returnUrl: overrides.returnUrl || process.env.VNP_RETURN_URL,
  };
  if (!config.tmnCode || !config.hashSecret || !config.vnpUrl || !config.returnUrl) {
    const error = new Error("Cổng thanh toán VNPay chưa được cấu hình đầy đủ!");
    error.code = "VNPAY_NOT_CONFIGURED";
    throw error;
  }
  return config;
};

/** VNPay yêu cầu IPv4; localhost IPv6 (::1) được đổi về 127.0.0.1. */
export const normalizeIpAddr = (ipAddr) => {
  let ip = `${ipAddr || "127.0.0.1"}`.split(",")[0].trim();
  if (ip === "::1" || ip === "::ffff:127.0.0.1") ip = "127.0.0.1";
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  return ip || "127.0.0.1";
};

export const isVnpayConfigured = () =>
  Boolean(
    process.env.VNP_TMN_CODE &&
      process.env.VNP_HASH_SECRET &&
      process.env.VNP_URL &&
      process.env.VNP_RETURN_URL
  );

/**
 * URL API QueryDR (truy vấn kết quả giao dịch).
 * Ưu tiên `VNP_QUERY_URL`; nếu không có thì suy ra theo môi trường của `VNP_URL`.
 */
export const getQueryUrl = (overrides = {}) => {
  if (overrides.queryUrl || process.env.VNP_QUERY_URL) {
    return overrides.queryUrl || process.env.VNP_QUERY_URL;
  }
  const payUrl = `${overrides.vnpUrl || process.env.VNP_URL || ""}`.toLowerCase();
  if (payUrl.includes("sandbox.vnpaytest.vn")) {
    return "https://sandbox.vnpaytest.vn/merchant_webapi/api/transaction";
  }
  if (payUrl.includes("sandbox")) {
    return "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction";
  }
  return "https://vnpayment.vn/merchant_webapi/api/transaction";
};

export const isVnpayQueryConfigured = () =>
  Boolean(
    process.env.VNP_TMN_CODE &&
      process.env.VNP_HASH_SECRET &&
      getQueryUrl()
  );

const getQueryConfig = (overrides = {}) => {
  const config = {
    tmnCode: overrides.tmnCode || process.env.VNP_TMN_CODE,
    hashSecret: overrides.hashSecret || process.env.VNP_HASH_SECRET,
    queryUrl: getQueryUrl(overrides),
  };
  if (!config.tmnCode || !config.hashSecret || !config.queryUrl) {
    const error = new Error("Cổng thanh toán VNPay chưa được cấu hình đầy đủ!");
    error.code = "VNPAY_NOT_CONFIGURED";
    throw error;
  }
  return config;
};

const QUERY_REQUEST_ID_FIELDS = [
  "vnp_RequestId",
  "vnp_Version",
  "vnp_Command",
  "vnp_TmnCode",
  "vnp_TxnRef",
  "vnp_TransactionDate",
  "vnp_CreateDate",
  "vnp_IpAddr",
  "vnp_OrderInfo",
];

const QUERY_RESPONSE_FIELDS = [
  "vnp_ResponseId",
  "vnp_Command",
  "vnp_ResponseCode",
  "vnp_Message",
  "vnp_TmnCode",
  "vnp_TxnRef",
  "vnp_Amount",
  "vnp_BankCode",
  "vnp_PayDate",
  "vnp_TransactionNo",
  "vnp_TransactionType",
  "vnp_TransactionStatus",
  "vnp_OrderInfo",
  "vnp_PromotionCode",
  "vnp_PromotionAmount",
];

const safeEqualHex = (expected, received) => {
  const a = Buffer.from(`${expected || ""}`.toLowerCase(), "utf8");
  const b = Buffer.from(`${received || ""}`.toLowerCase(), "utf8");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
};

/**
 * Tạo payload QueryDR (vnp_Command=querydr) kèm chữ ký.
 * checksum = HMAC_SHA512(secret, requestId|version|command|tmnCode|txnRef|transactionDate|createDate|ipAddr|orderInfo)
 */
export const buildQueryDrPayload = ({
  txnRef,
  transactionDate,
  ipAddr = "127.0.0.1",
  orderInfo,
  now = new Date(),
  requestId,
  tmnCode,
  hashSecret,
}) => {
  if (!txnRef) throw new Error("Thiếu mã giao dịch VNPay!");
  if (!transactionDate) throw new Error("Thiếu thời gian giao dịch VNPay!");
  const config = getQueryConfig({ tmnCode, hashSecret });
  const reqId =
    requestId ||
    `${formatVnpayDate(now)}${crypto.randomBytes(4).toString("hex")}`.slice(0, 32);
  const createDate = formatVnpayDate(now);
  const info = `${orderInfo || `Kiem tra giao dich ${txnRef}`}`.slice(0, 255);
  const payload = {
    vnp_RequestId: `${reqId}`,
    vnp_Version: "2.1.0",
    vnp_Command: "querydr",
    vnp_TmnCode: config.tmnCode,
    vnp_TxnRef: `${txnRef}`,
    vnp_OrderInfo: info,
    vnp_TransactionDate: `${transactionDate}`,
    vnp_CreateDate: createDate,
    vnp_IpAddr: normalizeIpAddr(ipAddr),
  };
  const signData = QUERY_REQUEST_ID_FIELDS.map((field) => payload[field] ?? "").join("|");
  payload.vnp_SecureHash = sign(signData, config.hashSecret);
  return { payload, signature: payload.vnp_SecureHash, queryUrl: config.queryUrl };
};

/** Xác minh chữ ký phản hồi QueryDR của VNPay. */
export const verifyQueryDrResponse = (data = {}, overrides = {}) => {
  const secretKey = overrides.hashSecret || process.env.VNP_HASH_SECRET;
  const rawHash = data?.vnp_SecureHash;
  const secureHash = Array.isArray(rawHash) ? `${rawHash[rawHash.length - 1] || ""}` : `${rawHash || ""}`;
  const signData = QUERY_RESPONSE_FIELDS.map((field) => `${data?.[field] ?? ""}`).join("|");
  const signed = secretKey ? sign(signData, secretKey) : "";
  const isValid = Boolean(secretKey && secureHash && safeEqualHex(signed, secureHash));
  const amountRaw = Number(data?.vnp_Amount || 0);
  return {
    isValid,
    responseCode: `${data?.vnp_ResponseCode || ""}`,
    transactionStatus: `${data?.vnp_TransactionStatus || ""}`,
    txnRef: `${data?.vnp_TxnRef || ""}`,
    amountVnd: Number.isFinite(amountRaw) ? amountRaw / 100 : 0,
    transactionNo: `${data?.vnp_TransactionNo || ""}`,
    bankCode: `${data?.vnp_BankCode || ""}`,
    payDate: `${data?.vnp_PayDate || ""}`,
    orderInfo: `${data?.vnp_OrderInfo || ""}`,
    message: `${data?.vnp_Message || ""}`,
    raw: data,
  };
};

/**
 * Gọi VNPay QueryDR để đối soát một giao dịch.
 * `fetchImpl` cho phép inject trong test; mặc định dùng fetch toàn cục.
 */
export const queryVnpayTransaction = async ({
  txnRef,
  transactionDate,
  ipAddr = "127.0.0.1",
  orderInfo,
  now = new Date(),
  requestId,
  tmnCode,
  hashSecret,
  queryUrl,
  fetchImpl,
  timeoutMs = 10000,
} = {}) => {
  const { payload, queryUrl: url } = buildQueryDrPayload({
    txnRef,
    transactionDate,
    ipAddr,
    orderInfo,
    now,
    requestId,
    tmnCode,
    hashSecret,
  });
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== "function") {
    throw new Error("Môi trường không hỗ trợ fetch để gọi VNPay!");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await doFetch(queryUrl || url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!response?.ok) {
    const error = new Error(`VNPay QueryDR trả về HTTP ${response?.status ?? "unknown"}`);
    error.code = "VNPAY_QUERY_HTTP_ERROR";
    throw error;
  }
  const data = await response.json();
  return verifyQueryDrResponse(data, { hashSecret });
};

/**
 * Tạo URL thanh toán VNPay.
 * @param {{ orderId: string, amountVnd: number, ipAddr?: string, orderInfo?: string, locale?: string, returnUrl?: string, createDate?: Date }} options
 */
export const createPaymentUrl = ({
  orderId,
  amountVnd,
  ipAddr,
  orderInfo,
  locale = "vn",
  returnUrl,
  createDate = new Date(),
}) => {
  const config = getConfig({ returnUrl });
  const amount = Math.round(Number(amountVnd));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Số tiền thanh toán không hợp lệ!");
  }

  const vnpParams = {
    vnp_Version: "2.1.0",
    vnp_Command: "pay",
    vnp_TmnCode: config.tmnCode,
    vnp_Locale: locale,
    vnp_CurrCode: "VND",
    vnp_TxnRef: String(orderId),
    vnp_OrderInfo: orderInfo || `Thanh toan don hang ${orderId}`,
    vnp_OrderType: "other",
    vnp_Amount: 100 * amount,
    vnp_ReturnUrl: config.returnUrl,
    vnp_IpAddr: normalizeIpAddr(ipAddr),
    vnp_CreateDate: formatVnpayDate(createDate),
  };

  const signData = buildSignData(vnpParams);
  const secureHash = sign(signData, config.hashSecret);
  return `${config.vnpUrl}?${signData}&vnp_SecureHash=${secureHash}`;
};

/**
 * Xác minh query VNPay trả về (return URL hoặc IPN).
 * Chỉ nhận các tham số dạng chuỗi, bỏ vnp_SecureHash/vnp_SecureHashType khỏi dữ liệu ký.
 */
export const verifyVnpayParams = (query = {}, overrides = {}) => {
  const secretKey = overrides.hashSecret || process.env.VNP_HASH_SECRET;
  const rawHash = query?.vnp_SecureHash;
  const secureHash = Array.isArray(rawHash) ? `${rawHash[rawHash.length - 1] || ""}` : `${rawHash || ""}`;

  const params = {};
  for (const [key, value] of Object.entries(query || {})) {
    if (key === "vnp_SecureHash" || key === "vnp_SecureHashType") continue;
    params[key] = Array.isArray(value) ? `${value[value.length - 1] ?? ""}` : `${value ?? ""}`;
  }

  const signData = buildSignData(params);
  const signed = secretKey ? sign(signData, secretKey) : "";
  let isValid = false;
  if (secretKey && secureHash) {
    const a = Buffer.from(secureHash.toLowerCase(), "utf8");
    const b = Buffer.from(signed.toLowerCase(), "utf8");
    isValid = a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  const amountRaw = Number(params.vnp_Amount || 0);
  return {
    isValid,
    responseCode: params.vnp_ResponseCode || "",
    transactionStatus: params.vnp_TransactionStatus || "",
    txnRef: params.vnp_TxnRef || "",
    amountVnd: Number.isFinite(amountRaw) ? amountRaw / 100 : 0,
    transactionNo: params.vnp_TransactionNo || "",
    bankCode: params.vnp_BankCode || "",
    payDate: params.vnp_PayDate || "",
    orderInfo: params.vnp_OrderInfo || "",
    message: isValid ? "Checksum ok" : "Checksum failed",
  };
};
