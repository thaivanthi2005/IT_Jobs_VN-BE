import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DAY_MS,
  TOPUP_PACKS,
  POSTING_PACKAGES,
  BOOST_PACKAGES,
  calculatePrepaidRefund,
} from "../config/credits.js";
import {
  createPaymentUrl,
  verifyVnpayParams,
  formatVnpayDate,
  normalizeIpAddr,
  buildSignData,
} from "../helper/vnpay.helper.js";
import {
  isJobBoosted,
  sortJobsForPublicDisplay,
} from "../helper/job.helper.js";

test("bảng giá credit đúng chính sách đã chốt", () => {
  assert.deepEqual(
    TOPUP_PACKS.map((p) => [p.priceVnd, p.credits]),
    [
      [99000, 100],
      [199000, 220],
      [499000, 580],
      [999000, 1250],
    ]
  );
  assert.equal(POSTING_PACKAGES[30].credits, 49);
  assert.equal(POSTING_PACKAGES[60].credits, 79);
  assert.equal(BOOST_PACKAGES.daily.credits, 15);
  assert.equal(BOOST_PACKAGES.prepaid7.credits, 79);
  assert.equal(BOOST_PACKAGES.prepaid30.credits, 249);
});

test("gỡ gói đẩy trả trước 30 ngày sau 10 ngày: hoàn 83, mất 83", () => {
  const startedAt = new Date("2026-01-01T00:00:00.000Z");
  const now = new Date(startedAt.getTime() + 10 * DAY_MS);
  const result = calculatePrepaidRefund(
    {
      boostMode: "prepaid",
      boostPackageDays: 30,
      boostCreditsPaid: 249,
      boostStartedAt: startedAt,
      boostUntil: new Date(startedAt.getTime() + 30 * DAY_MS),
    },
    now
  );
  assert.equal(result.eligible, true);
  assert.equal(result.usedDays, 10);
  assert.equal(result.unusedDays, 20);
  assert.equal(result.unusedValue, 166);
  assert.equal(result.refundCredits, 83);
});

test("gỡ giữa ngày: số ngày đã dùng được làm tròn lên", () => {
  const startedAt = new Date("2026-01-01T00:00:00.000Z");
  // 10 ngày + 1 giờ => dùng 11 ngày
  const result = calculatePrepaidRefund(
    {
      boostMode: "prepaid",
      boostPackageDays: 30,
      boostCreditsPaid: 249,
      boostStartedAt: startedAt,
      boostUntil: new Date(startedAt.getTime() + 30 * DAY_MS),
    },
    new Date(startedAt.getTime() + 10 * DAY_MS + 3600_000)
  );
  assert.equal(result.usedDays, 11);
  assert.equal(result.unusedDays, 19);
  assert.equal(result.refundCredits, 78); // floor(0.5 * 19 * 8.3) = floor(78.85)
});

test("gói 7 ngày và gói theo ngày / hết hạn xử lý đúng", () => {
  const startedAt = new Date("2026-01-01T00:00:00.000Z");
  const refund7 = calculatePrepaidRefund(
    {
      boostMode: "prepaid",
      boostPackageDays: 7,
      boostCreditsPaid: 79,
      boostStartedAt: startedAt,
      boostUntil: new Date(startedAt.getTime() + 7 * DAY_MS),
    },
    new Date(startedAt.getTime() + 1.5 * DAY_MS)
  );
  assert.equal(refund7.usedDays, 2);
  assert.equal(refund7.unusedDays, 5);
  assert.equal(refund7.refundCredits, 28); // floor(0.5 * 5 * 79/7) = floor(28.214)

  const daily = calculatePrepaidRefund(
    {
      boostMode: "daily",
      boostPackageDays: 1,
      boostCreditsPaid: 15,
      boostStartedAt: startedAt,
      boostUntil: new Date(startedAt.getTime() + DAY_MS),
    },
    new Date(startedAt.getTime() + 3600_000)
  );
  assert.equal(daily.eligible, false);
  assert.equal(daily.refundCredits, 0);
  assert.equal(daily.reason, "daily_no_refund");

  const expired = calculatePrepaidRefund(
    {
      boostMode: "prepaid",
      boostPackageDays: 30,
      boostCreditsPaid: 249,
      boostStartedAt: startedAt,
      boostUntil: new Date(startedAt.getTime() + 30 * DAY_MS),
    },
    new Date(startedAt.getTime() + 31 * DAY_MS)
  );
  assert.equal(expired.eligible, false);
  assert.equal(expired.refundCredits, 0);

  // Boost còn hạn nhưng tin đã hết hạn đăng: không hoàn (chính sách hết hạn).
  const jobExpired = calculatePrepaidRefund(
    {
      boostMode: "prepaid",
      boostPackageDays: 30,
      boostCreditsPaid: 249,
      boostStartedAt: startedAt,
      boostUntil: new Date(startedAt.getTime() + 30 * DAY_MS),
      expiresAt: new Date(startedAt.getTime() + 5 * DAY_MS),
    },
    new Date(startedAt.getTime() + 6 * DAY_MS)
  );
  assert.equal(jobExpired.eligible, false);
  assert.equal(jobExpired.refundCredits, 0);
  assert.equal(jobExpired.reason, "job_expired");
});

test("VNPay: tạo URL, xác minh chữ ký và phát hiện sửa tham số", async () => {
  const saved = { ...process.env };
  process.env.VNP_TMN_CODE = "TESTCODE";
  process.env.VNP_HASH_SECRET = "TESTSECRET";
  process.env.VNP_URL = "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html";
  process.env.VNP_RETURN_URL = "http://localhost:4000/company/wallet/vnpay-return";
  try {
    const url = createPaymentUrl({
      orderId: "66aa11bb22cc33dd44ee55ff",
      amountVnd: 99000,
      ipAddr: "::1",
      orderInfo: "Nap 100 credit goi pack_99",
      createDate: new Date("2026-01-01T00:00:00.000Z"),
    });
    assert.ok(url.startsWith("https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?"));
    const query = Object.fromEntries(new URL(url).searchParams.entries());
    assert.equal(query.vnp_Amount, "9900000");
    assert.equal(query.vnp_TxnRef, "66aa11bb22cc33dd44ee55ff");
    assert.equal(query.vnp_IpAddr, "127.0.0.1");
    assert.equal(query.vnp_CreateDate, "20260101070000"); // GMT+7
    assert.equal(query.vnp_SecureHash.length, 128);

    const verified = verifyVnpayParams({ ...query, vnp_ResponseCode: "00" });
    // Thêm vnp_ResponseCode sau khi ký làm chữ ký không còn hợp lệ.
    assert.equal(verified.isValid, false);

    // Giả lập query VNPay trả về: ký lại toàn bộ tham số trả về.
    const returned = {
      ...query,
      vnp_ResponseCode: "00",
      vnp_TransactionNo: "123456",
      vnp_BankCode: "NCB",
    };
    delete returned.vnp_SecureHash;
    const { createHmac } = await import("node:crypto");
    returned.vnp_SecureHash = createHmac("sha512", "TESTSECRET")
      .update(buildSignData(returned))
      .digest("hex");

    const ok = verifyVnpayParams(returned);
    assert.equal(ok.isValid, true);
    assert.equal(ok.responseCode, "00");
    assert.equal(ok.txnRef, "66aa11bb22cc33dd44ee55ff");
    assert.equal(ok.amountVnd, 99000);

    const tampered = verifyVnpayParams({ ...returned, vnp_Amount: "100" });
    assert.equal(tampered.isValid, false);

    assert.equal(formatVnpayDate(new Date("2026-12-31T17:30:05.000Z")), "20270101003005");
    assert.equal(normalizeIpAddr("::ffff:10.0.0.2"), "10.0.0.2");
  } finally {
    for (const key of ["VNP_TMN_CODE", "VNP_HASH_SECRET", "VNP_URL", "VNP_RETURN_URL"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
});

test("tin đang đẩy TOP xếp trước, cùng đẩy thì boostStartedAt mới hơn trước", () => {
  const now = new Date("2026-06-01T00:00:00.000Z");
  const jobs = [
    { _id: "normal-new", createdAt: new Date("2026-05-30T00:00:00Z"), boostUntil: null },
    { _id: "boost-old", createdAt: new Date("2026-01-01T00:00:00Z"), boostStartedAt: new Date("2026-05-01T00:00:00Z"), boostUntil: new Date("2026-06-10T00:00:00Z") },
    { _id: "normal-old", createdAt: new Date("2026-01-01T00:00:00Z"), boostUntil: new Date("2026-05-01T00:00:00Z") },
    { _id: "boost-new", createdAt: new Date("2026-02-01T00:00:00Z"), boostStartedAt: new Date("2026-05-20T00:00:00Z"), boostUntil: new Date("2026-06-05T00:00:00Z") },
  ];
  assert.equal(isJobBoosted(jobs[1], now), true);
  assert.equal(isJobBoosted(jobs[2], now), false); // boost hết hạn coi như tin thường
  assert.deepEqual(
    sortJobsForPublicDisplay(jobs, now).map((job) => job._id),
    ["boost-new", "boost-old", "normal-new", "normal-old"]
  );
});
