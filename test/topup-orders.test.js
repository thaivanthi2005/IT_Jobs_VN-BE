import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";
import {
  buildQueryDrPayload,
  verifyQueryDrResponse,
  queryVnpayTransaction,
  getQueryUrl,
  isVnpayQueryConfigured,
} from "../helper/vnpay.helper.js";

const SECRET = "test-vnpay-secret-0123456789abcdef";
const RESPONSE_FIELDS = [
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

const signResponse = (data, secret = SECRET) => {
  const signData = RESPONSE_FIELDS.map((field) => `${data[field] ?? ""}`).join("|");
  return crypto.createHmac("sha512", secret).update(Buffer.from(signData, "utf-8")).digest("hex");
};

const withEnv = async (values, fn) => {
  const saved = {};
  for (const key of Object.keys(values)) saved[key] = process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
};

const VNPAY_ENV = {
  VNP_TMN_CODE: "TESTCODE",
  VNP_HASH_SECRET: SECRET,
  VNP_URL: "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html",
  VNP_QUERY_URL: undefined,
};

test("QueryDR: payload ký đúng checksum pipe-separated và đủ trường bắt buộc", async () => {
  await withEnv({ ...VNPAY_ENV, VNP_QUERY_URL: undefined }, async () => {
    const now = new Date("2026-06-01T03:00:00.000Z"); // 10:00:00 GMT+7
    const { payload, queryUrl } = buildQueryDrPayload({
      txnRef: "64b000000000000000000001",
      transactionDate: "20260601100000",
      ipAddr: "::1",
      orderInfo: "Kiem tra don hang",
      requestId: "REQ123456",
      now,
    });

    assert.equal(
      queryUrl,
      "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction"
    );
    assert.equal(payload.vnp_RequestId, "REQ123456");
    assert.equal(payload.vnp_Version, "2.1.0");
    assert.equal(payload.vnp_Command, "querydr");
    assert.equal(payload.vnp_TmnCode, "TESTCODE");
    assert.equal(payload.vnp_TxnRef, "64b000000000000000000001");
    assert.equal(payload.vnp_TransactionDate, "20260601100000");
    assert.equal(payload.vnp_CreateDate, "20260601100000");
    assert.equal(payload.vnp_IpAddr, "127.0.0.1");
    assert.equal(payload.vnp_OrderInfo, "Kiem tra don hang");

    const signData =
      "REQ123456|2.1.0|querydr|TESTCODE|64b000000000000000000001|" +
      "20260601100000|20260601100000|127.0.0.1|Kiem tra don hang";
    const expected = crypto
      .createHmac("sha512", SECRET)
      .update(signData, "utf-8")
      .digest("hex");
    assert.equal(payload.vnp_SecureHash, expected);
  });
});

test("QueryDR: xác minh chữ ký phản hồi và phát hiện sửa dữ liệu", async () => {
  await withEnv(VNPAY_ENV, async () => {
    const data = {
      vnp_ResponseId: "RESP1",
      vnp_Command: "querydr",
      vnp_ResponseCode: "00",
      vnp_Message: "QueryDR Success",
      vnp_TmnCode: "TESTCODE",
      vnp_TxnRef: "ORDER1",
      vnp_Amount: "19900000",
      vnp_BankCode: "NCB",
      vnp_PayDate: "20260601100000",
      vnp_TransactionNo: "14001234",
      vnp_TransactionType: "01",
      vnp_TransactionStatus: "00",
      vnp_OrderInfo: "Nap credit",
      vnp_PromotionCode: "",
      vnp_PromotionAmount: "",
    };
    data.vnp_SecureHash = signResponse(data);
    const valid = verifyQueryDrResponse(data);
    assert.equal(valid.isValid, true);
    assert.equal(valid.amountVnd, 199000);
    assert.equal(valid.transactionStatus, "00");
    assert.equal(valid.txnRef, "ORDER1");

    const tampered = { ...data, vnp_Amount: "1000000" };
    const invalid = verifyQueryDrResponse(tampered);
    assert.equal(invalid.isValid, false);
  });
});

test("QueryDR: gọi API bằng fetch, gửi JSON và trả kết quả đã xác minh", async () => {
  await withEnv(VNPAY_ENV, async () => {
    const responseData = {
      vnp_ResponseId: "RESP2",
      vnp_Command: "querydr",
      vnp_ResponseCode: "00",
      vnp_Message: "QueryDR Success",
      vnp_TmnCode: "TESTCODE",
      vnp_TxnRef: "ORDER2",
      vnp_Amount: "9900000",
      vnp_BankCode: "NCB",
      vnp_PayDate: "20260601100000",
      vnp_TransactionNo: "14005678",
      vnp_TransactionType: "01",
      vnp_TransactionStatus: "00",
      vnp_OrderInfo: "Nap 100 credit",
      vnp_PromotionCode: "",
      vnp_PromotionAmount: "",
    };
    responseData.vnp_SecureHash = signResponse(responseData);

    let captured = null;
    const mockFetch = async (url, options) => {
      captured = { url, options, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => responseData };
    };

    const result = await queryVnpayTransaction({
      txnRef: "ORDER2",
      transactionDate: "20260601100000",
      orderInfo: "Nap 100 credit",
      now: new Date("2026-06-01T03:05:00.000Z"),
      requestId: "REQ2",
      fetchImpl: mockFetch,
    });

    assert.equal(
      captured.url,
      "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction"
    );
    assert.equal(captured.options.method, "POST");
    assert.equal(captured.body.vnp_Command, "querydr");
    assert.equal(captured.body.vnp_TxnRef, "ORDER2");
    assert.ok(captured.body.vnp_SecureHash);
    assert.equal(result.isValid, true);
    assert.equal(result.amountVnd, 99000);
    assert.equal(result.payDate, "20260601100000");
  });
});

test("QueryDR: ném lỗi khi HTTP không thành công", async () => {
  await withEnv(VNPAY_ENV, async () => {
    const mockFetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
    await assert.rejects(
      () =>
        queryVnpayTransaction({
          txnRef: "ORDER3",
          transactionDate: "20260601100000",
          fetchImpl: mockFetch,
        }),
      /HTTP 503/
    );
  });
});

test("getQueryUrl suy ra đúng môi trường sandbox / production", async () => {
  await withEnv({ VNP_QUERY_URL: undefined, VNP_URL: "https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html" }, async () => {
    assert.equal(getQueryUrl(), "https://sandbox.vnpaytest.vn/merchant_webapi/api/transaction");
  });
  await withEnv({ VNP_QUERY_URL: undefined, VNP_URL: "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html" }, async () => {
    assert.equal(getQueryUrl(), "https://sandbox.vnpayment.vn/merchant_webapi/api/transaction");
  });
  await withEnv({ VNP_QUERY_URL: undefined, VNP_URL: "https://pay.vnpay.vn/vpcpay.html" }, async () => {
    assert.equal(getQueryUrl(), "https://vnpayment.vn/merchant_webapi/api/transaction");
  });
  await withEnv({ VNP_QUERY_URL: "https://custom.example/api", VNP_URL: "https://pay.vnpay.vn/vpcpay.html" }, async () => {
    assert.equal(getQueryUrl(), "https://custom.example/api");
  });
});

test("isVnpayQueryConfigured đòi hỏi đủ tmnCode, hashSecret và URL", async () => {
  await withEnv(
    { VNP_TMN_CODE: "TESTCODE", VNP_HASH_SECRET: SECRET, VNP_URL: "https://pay.vnpay.vn/vpcpay.html", VNP_QUERY_URL: undefined },
    async () => assert.equal(isVnpayQueryConfigured(), true)
  );
  await withEnv({ VNP_TMN_CODE: "", VNP_HASH_SECRET: SECRET }, async () => {
    assert.equal(isVnpayQueryConfigured(), false);
  });
});
