/**
 * Cấu hình ví credit cho nhà tuyển dụng (employer-only).
 *
 * 1 credit = 1.000đ. Ứng viên hoàn toàn miễn phí, không có gói cho ứng viên.
 * Mọi mức giá tập trung ở đây để controller, cron và frontend cùng đọc một nguồn.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;

/** 1 credit tương ứng bao nhiêu VND (chỉ dùng để hiển thị/quy đổi). */
export const CREDIT_VALUE_VND = 1000;

/** Các gói nạp credit qua VNPay. `priceVnd` là số tiền thật gửi sang VNPay. */
export const TOPUP_PACKS = [
  { id: "pack_99", name: "Gói Khởi Đầu", priceVnd: 99000, credits: 100 },
  { id: "pack_199", name: "Gói Chuyên Nghiệp", priceVnd: 199000, credits: 220 },
  { id: "pack_499", name: "Gói Tăng Tốc", priceVnd: 499000, credits: 580 },
  { id: "pack_999", name: "Gói Doanh Nghiệp", priceVnd: 999000, credits: 1250 },
];

export const TOPUP_PACK_MAP = Object.fromEntries(
  TOPUP_PACKS.map((pack) => [pack.id, pack])
);

/** Thời hạn đăng tin và số credit phải trả khi tạo tin. Không hoàn khi gỡ tin. */
export const POSTING_PACKAGES = {
  30: { durationDays: 30, credits: 49 },
  60: { durationDays: 60, credits: 79 },
};

/** Các gói đẩy tin lên TOP. */
export const BOOST_PACKAGES = {
  daily: {
    id: "daily",
    name: "Đẩy TOP theo ngày",
    mode: "daily",
    days: 1,
    credits: 15,
    autoRenew: true,
    description: "15 credit/ngày, tự động trừ mỗi ngày cho tới khi gỡ",
  },
  prepaid7: {
    id: "prepaid7",
    name: "Đẩy TOP 7 ngày",
    mode: "prepaid",
    days: 7,
    credits: 79,
    autoRenew: false,
    description: "Trả trước 79 credit cho 7 ngày",
  },
  prepaid30: {
    id: "prepaid30",
    name: "Đẩy TOP 30 ngày",
    mode: "prepaid",
    days: 30,
    credits: 249,
    autoRenew: false,
    description: "Trả trước 249 credit cho 30 ngày",
  },
};

export const BOOST_PACKAGE_LIST = Object.values(BOOST_PACKAGES);

/** Credit trừ mỗi ngày cho gói đẩy theo ngày. */
export const DAILY_BOOST_CREDITS = BOOST_PACKAGES.daily.credits;

/** Khi gỡ đẩy gói trả trước giữa kỳ: chỉ hoàn 50% giá trị những ngày chưa dùng. */
export const BOOST_REFUND_PERCENT = 50;

/** Cảnh báo số dư thấp khi ví còn <= ngưỡng này (credit). */
export const LOW_BALANCE_THRESHOLD = 20;

/** Số giờ trước khi hết hạn thì gửi nhắc (tin đăng / gói đẩy TOP). */
export const JOB_EXPIRY_NOTICE_HOURS = 72;
export const BOOST_EXPIRY_NOTICE_HOURS = 24;

/** Đơn nạp pending quá số phút này sẽ tự động hủy. */
export const TOPUP_PENDING_EXPIRE_MINUTES = 30;

/**
 * Tính tiền hoàn khi gỡ đẩy tin trả trước giữa kỳ.
 *
 * Công thức:
 *   dailyRate   = packageCredits / packageDays
 *   usedDays    = làm tròn LÊN số ngày đã trôi qua
 *   unusedValue = (packageDays - usedDays) * dailyRate
 *   refund      = floor(50% * unusedValue)
 *
 * Ví dụ: gói 30 ngày = 249 credit, gỡ sau 10 ngày
 *   usedDays = 10, unusedValue = 20 * 8.3 = 166, refund = floor(83) = 83 credit.
 *
 * Gói theo ngày không hoàn (đã dùng ngày nào trừ ngày đó, gỡ là dừng trừ tiếp).
 * Hết hạn tự nhiên / bị admin gỡ vì vi phạm: không hoàn.
 */
export const calculatePrepaidRefund = (job, now = new Date()) => {
  const current = now instanceof Date ? now : new Date(now);
  const result = {
    eligible: false,
    mode: job?.boostMode || "none",
    packageDays: Number(job?.boostPackageDays) || 0,
    packageCredits: Number(job?.boostCreditsPaid) || 0,
    usedDays: 0,
    unusedDays: 0,
    dailyRate: 0,
    unusedValue: 0,
    refundCredits: 0,
    reason: "not_boosted",
  };

  const active = job?.boostUntil && new Date(job.boostUntil).getTime() > current.getTime();
  if (!active) return result;

  // Tin đã hết hạn đăng thì không hoàn phần đẩy còn lại (kể cả gói trả trước).
  const jobExpired =
    job?.expiresAt && new Date(job.expiresAt).getTime() <= current.getTime();
  if (jobExpired) {
    result.reason = "job_expired";
    return result;
  }

  if (result.mode === "daily") {
    result.reason = "daily_no_refund";
    return result;
  }

  if (result.mode !== "prepaid" || result.packageDays <= 0 || result.packageCredits <= 0) {
    return result;
  }

  const startedAt = job?.boostStartedAt ? new Date(job.boostStartedAt) : null;
  if (!startedAt || Number.isNaN(startedAt.getTime())) {
    result.reason = "missing_start_time";
    return result;
  }

  const elapsedMs = Math.max(0, current.getTime() - startedAt.getTime());
  const usedDays = Math.min(result.packageDays, Math.ceil(elapsedMs / DAY_MS));
  const unusedDays = Math.max(0, result.packageDays - usedDays);
  const dailyRate = result.packageCredits / result.packageDays;
  const unusedValue = unusedDays * dailyRate;
  const refundCredits = Math.floor((unusedValue * BOOST_REFUND_PERCENT) / 100 + 1e-9);

  result.eligible = refundCredits > 0;
  result.usedDays = usedDays;
  result.unusedDays = unusedDays;
  result.dailyRate = dailyRate;
  result.unusedValue = unusedValue;
  result.refundCredits = Math.max(0, refundCredits);
  result.reason = refundCredits > 0 ? "ok" : "nothing_left";
  return result;
};

/** Thông báo lỗi thiếu credit, dùng chung cho đăng tin / đẩy tin. */
export const insufficientCreditMessage = (required, balance, action = "thực hiện thao tác này") =>
  `Số dư credit không đủ! Cần ${required} credit để ${action}, hiện có ${balance} credit. Vui lòng nạp thêm credit.`;
