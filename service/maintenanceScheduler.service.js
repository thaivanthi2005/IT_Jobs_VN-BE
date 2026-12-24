import Job from "../model/job.model.js";
import {
  JOB_EXPIRY_NOTICE_HOURS,
  BOOST_EXPIRY_NOTICE_HOURS,
} from "../config/credits.js";
import { createNotification } from "./credit.service.js";
import {
  queueJobExpiringEmail,
  queueBoostExpiringEmail,
} from "./email.service.js";
import { expireUnpaidTopupOrders } from "./topupOrder.service.js";

/**
 * Cron bảo trì chạy trong tiến trình BE:
 *  - Gửi nhắc tin tuyển dụng sắp hết hạn (mặc định trước 72 giờ).
 *  - Gửi nhắc gói đẩy TOP trả trước sắp hết hạn (mặc định trước 24 giờ).
 *  - Đối soát VNPay rồi tự hủy đơn nạp pending quá hạn.
 *
 * Chống gửi trùng: mỗi job có cờ `expiryNotifiedAt` / `boostExpiryNotifiedAt`
 * và chỉ worker claim được cờ nguyên tử mới gửi thông báo.
 */

let running = false;
let timer = null;

const HOUR_MS = 60 * 60 * 1000;

const readPositiveNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const getMaintenanceConfig = () => ({
  jobNoticeHours: readPositiveNumber(
    process.env.JOB_EXPIRY_NOTICE_HOURS,
    JOB_EXPIRY_NOTICE_HOURS
  ),
  boostNoticeHours: readPositiveNumber(
    process.env.BOOST_EXPIRY_NOTICE_HOURS,
    BOOST_EXPIRY_NOTICE_HOURS
  ),
});

/**
 * Quét tin đăng / gói đẩy sắp hết hạn và gửi nhắc.
 * Có thể gọi thủ công trong test hoặc từ scheduler.
 */
export const runExpiryNotifications = async ({
  now = new Date(),
  jobNoticeHours,
  boostNoticeHours,
} = {}) => {
  const current = now instanceof Date ? now : new Date(now);
  const config = getMaintenanceConfig();
  const jobHours = readPositiveNumber(jobNoticeHours, config.jobNoticeHours);
  const boostHours = readPositiveNumber(boostNoticeHours, config.boostNoticeHours);
  const summary = {
    jobsNotified: 0,
    boostsNotified: 0,
    skipped: 0,
  };

  const jobWindowEnd = new Date(current.getTime() + jobHours * HOUR_MS);
  const expiryFilter = {
    status: "active",
    expiresAt: { $gt: current, $lte: jobWindowEnd },
    expiryNotifiedAt: null,
  };

  const dueJobs = await Job.find(expiryFilter, {
    companyId: 1,
    title: 1,
    expiresAt: 1,
  })
    .limit(200)
    .lean();

  for (const job of dueJobs) {
    const claimed = await Job.findOneAndUpdate(
      { _id: job._id, ...expiryFilter },
      { $set: { expiryNotifiedAt: current } },
      { new: true }
    ).lean();
    if (!claimed) {
      summary.skipped += 1;
      continue;
    }

    const title = `${claimed.title || "Tin tuyển dụng"}`;
    const expiresText = new Date(claimed.expiresAt).toLocaleString("vi-VN");
    await createNotification({
      companyId: claimed.companyId,
      type: "job_expiring_soon",
      title: "Tin tuyển dụng sắp hết hạn",
      message: `Tin "${title}" sẽ hết hạn lúc ${expiresText}. Hết hạn, tin sẽ tự động ẩn khỏi trang công khai và không được hoàn credit đăng tin.`,
      jobId: String(claimed._id),
      meta: { expiresAt: claimed.expiresAt, noticeHours: jobHours },
    });
    queueJobExpiringEmail({ job: claimed, now: current }).catch(() => undefined);
    summary.jobsNotified += 1;
  }

  const boostWindowEnd = new Date(current.getTime() + boostHours * HOUR_MS);
  const boostFilter = {
    status: { $ne: "removed" },
    boostUntil: { $gt: current, $lte: boostWindowEnd },
    boostExpiryNotifiedAt: null,
    $and: [
      { $or: [{ expiresAt: null }, { expiresAt: { $gt: current } }] },
      // Chỉ nhắc gói trả trước hoặc gói ngày đã tắt tự động gia hạn.
      { $or: [{ boostMode: "prepaid" }, { boostMode: "daily", autoRenewBoost: false }] },
    ],
  };

  const dueBoosts = await Job.find(boostFilter, {
    companyId: 1,
    title: 1,
    boostMode: 1,
    boostUntil: 1,
  })
    .limit(200)
    .lean();

  for (const job of dueBoosts) {
    const claimed = await Job.findOneAndUpdate(
      { _id: job._id, ...boostFilter },
      { $set: { boostExpiryNotifiedAt: current } },
      { new: true }
    ).lean();
    if (!claimed) {
      summary.skipped += 1;
      continue;
    }

    const title = `${claimed.title || "Tin tuyển dụng"}`;
    const untilText = new Date(claimed.boostUntil).toLocaleString("vi-VN");
    await createNotification({
      companyId: claimed.companyId,
      type: "boost_expiring_soon",
      title: "Gói đẩy TOP sắp hết hạn",
      message: `Gói đẩy TOP tin "${title}" sẽ hết hạn lúc ${untilText}. Sau khi hết hạn, tin trở về thứ tự thông thường và không được hoàn credit cho thời gian còn lại.`,
      jobId: String(claimed._id),
      meta: { boostUntil: claimed.boostUntil, boostMode: claimed.boostMode },
    });
    queueBoostExpiringEmail({ job: claimed, now: current }).catch(() => undefined);
    summary.boostsNotified += 1;
  }

  return summary;
};

/** Chạy toàn bộ tác vụ bảo trì định kỳ. */
export const runMaintenanceTasks = async ({
  now = new Date(),
  reconcileOrders = true,
  fetchImpl,
} = {}) => {
  if (running) return { locked: true };
  running = true;
  const current = now instanceof Date ? now : new Date(now);
  try {
    const notifications = await runExpiryNotifications({ now: current });
    // Đối soát VNPay trước khi hủy các đơn nạp pending quá hạn.
    const orders = await expireUnpaidTopupOrders({
      now: current,
      reconcile: reconcileOrders,
      fetchImpl,
    });
    return { locked: false, notifications, orders };
  } finally {
    running = false;
  }
};

/** Khởi động cron bảo trì trong tiến trình BE (mặc định mỗi 60 giây). */
export const startMaintenanceScheduler = () => {
  if (timer) return timer;
  if (`${process.env.MAINTENANCE_CRON_ENABLED ?? "true"}`.toLowerCase() === "false") {
    console.log("[maintenance-cron] Đã tắt (MAINTENANCE_CRON_ENABLED=false)");
    return null;
  }

  const parsed = Number(process.env.MAINTENANCE_CRON_INTERVAL_MS);
  const intervalMs = Number.isFinite(parsed) && parsed >= 10000 ? parsed : 60000;

  const tick = () => {
    runMaintenanceTasks()
      .then((summary) => {
        const n = summary?.notifications;
        const o = summary?.orders;
        if (
          (n && (n.jobsNotified || n.boostsNotified)) ||
          (o && (o.cancelled || o.recovered || o.flagged))
        ) {
          console.log("[maintenance-cron]", JSON.stringify(summary));
        }
      })
      .catch((error) => console.error("[maintenance-cron]", error.message));
  };

  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  const firstTick = setTimeout(tick, 5000);
  firstTick.unref?.();

  console.log(`[maintenance-cron] Scheduler bảo trì chạy mỗi ${intervalMs}ms`);
  return timer;
};

export const stopMaintenanceScheduler = () => {
  if (timer) clearInterval(timer);
  timer = null;
};
