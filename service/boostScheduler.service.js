import Job from "../model/job.model.js";
import { DAILY_BOOST_CREDITS, DAY_MS } from "../config/credits.js";
import { debitCredits, createNotification, notifyLowBalance } from "./credit.service.js";

/**
 * Cron trừ credit cho gói "đẩy TOP theo ngày".
 *
 * Chống trừ trùng:
 *  1. Khóa trong tiến trình (`running`) để các tick không chồng nhau.
 *  2. Khóa ở tầng DB: mỗi job được "claim" bằng findOneAndUpdate có điều kiện
 *     đúng `boostUntil` cũ + `autoRenewBoost: true`; chỉ 1 worker thắng.
 *  3. Sổ cái có `idempotencyKey = boost_daily:<jobId>:<boostChargeSeq>` unique.
 *
 * Nếu ví không đủ 15 credit: tự động dừng đẩy (autoRenewBoost=false,
 * boostMode='none', boostUntil=null) và tạo thông báo cho nhà tuyển dụng.
 * Không bao giờ trừ âm ví.
 */

let running = false;
let timer = null;

const stopDailyBoost = async (job, reason, notify) => {
  await Job.updateOne(
    { _id: job._id, boostMode: "daily" },
    {
      $set: {
        autoRenewBoost: false,
        boostMode: "none",
        boostUntil: null,
        boostPackageDays: 0,
        boostCreditsPaid: 0,
        boostExpiryNotifiedAt: null,
      },
    }
  );
  if (notify) {
    await createNotification({
      companyId: job.companyId,
      type: "boost_stopped",
      title: "Đã dừng đẩy tin lên TOP",
      message: notify,
      jobId: String(job._id),
      meta: { reason, dailyCredits: DAILY_BOOST_CREDITS },
    });
  }
};

/**
 * Quét các tin đang đẩy theo ngày đã hết hạn 1 ngày và trừ credit gia hạn.
 * Có thể gọi thủ công trong test hoặc gọi từ scheduler.
 */
export const runDailyBoostCharges = async ({ now = new Date() } = {}) => {
  const current = now instanceof Date ? now : new Date(now);
  const summary = { processed: 0, charged: 0, stopped: 0, skipped: 0, locked: false };

  if (running) {
    return { ...summary, locked: true };
  }
  running = true;

  try {
    const dueJobs = await Job.find({
      status: { $ne: "removed" },
      boostMode: "daily",
      autoRenewBoost: true,
      boostUntil: { $lte: current },
    }).limit(200);

    for (const job of dueJobs) {
      summary.processed += 1;

      // Tin đã hết hạn đăng thì dừng đẩy, không trừ thêm credit.
      if (job.expiresAt && new Date(job.expiresAt).getTime() <= current.getTime()) {
        await stopDailyBoost(
          job,
          "job_expired",
          `Tin "${job.title}" đã hết hạn đăng nên hệ thống đã dừng đẩy TOP tự động.`
        );
        summary.stopped += 1;
        continue;
      }

      const previousUntil = job.boostUntil;
      const nextSeq = (Number(job.boostChargeSeq) || 0) + 1;
      const nextUntil = new Date(current.getTime() + DAY_MS);

      // Claim nguyên tử: chỉ worker sở hữu được quyền trừ tiền cho kỳ này.
      const claimed = await Job.findOneAndUpdate(
        {
          _id: job._id,
          status: { $ne: "removed" },
          boostMode: "daily",
          autoRenewBoost: true,
          boostUntil: previousUntil,
        },
        {
          $set: { boostUntil: nextUntil, lastBoostChargeAt: current },
          $inc: { boostChargeSeq: 1 },
        },
        { new: true }
      );

      if (!claimed) {
        summary.skipped += 1;
        continue;
      }

      try {
        const result = await debitCredits({
          companyId: job.companyId,
          credits: DAILY_BOOST_CREDITS,
          type: "boost_daily",
          description: `Đẩy tin "${job.title}" lên TOP 1 ngày`,
          idempotencyKey: `boost_daily:${claimed._id}:${nextSeq}`,
          meta: {
            jobId: String(claimed._id),
            packageId: "daily",
            boostUntil: nextUntil,
            chargeSeq: nextSeq,
          },
        });

        if (result.duplicate) {
          summary.skipped += 1;
        } else {
          summary.charged += 1;
        }
      } catch (error) {
        if (error?.code === "INSUFFICIENT_CREDITS") {
          // Không đủ credit: gỡ claim (trả boostUntil về null) và dừng gia hạn.
          await Job.updateOne(
            { _id: claimed._id, boostChargeSeq: nextSeq },
            {
              $set: {
                autoRenewBoost: false,
                boostMode: "none",
                boostUntil: null,
                boostPackageDays: 0,
                boostCreditsPaid: 0,
                boostExpiryNotifiedAt: null,
              },
            }
          );
          await notifyLowBalance({
            companyId: job.companyId,
            balance: Number(error.balance) || 0,
          });
          await createNotification({
            companyId: job.companyId,
            type: "boost_stopped",
            title: "Đã dừng đẩy tin lên TOP do hết credit",
            message:
              `Tin "${job.title}" đã dừng đẩy lên TOP vì số dư credit không đủ ` +
              `(cần ${DAILY_BOOST_CREDITS} credit/ngày để tiếp tục, hiện có ` +
              `${Number(error.balance) || 0} credit). Vui lòng nạp thêm credit rồi bật lại.`,
            jobId: String(claimed._id),
            meta: {
              reason: "insufficient_credits",
              required: DAILY_BOOST_CREDITS,
              balance: Number(error.balance) || 0,
            },
          });
          summary.stopped += 1;
        } else {
          // Lỗi kỹ thuật khác: hoàn lại claim để tick sau thử lại, tránh mất/trừ oan.
          await Job.updateOne(
            { _id: claimed._id, boostChargeSeq: nextSeq },
            {
              $set: {
                boostUntil: previousUntil,
                lastBoostChargeAt: job.lastBoostChargeAt || null,
              },
              $inc: { boostChargeSeq: -1 },
            }
          ).catch(() => undefined);
          console.error("[boost-cron] Lỗi trừ credit:", error.message);
        }
      }
    }
  } catch (error) {
    console.error("[boost-cron] Lỗi quét tin đẩy theo ngày:", error.message);
  } finally {
    running = false;
  }

  return summary;
};

/** Khởi động cron trong tiến trình BE. Mặc định quét mỗi 60 giây. */
export const startBoostScheduler = () => {
  if (timer) return timer;
  if (`${process.env.BOOST_CRON_ENABLED ?? "true"}`.toLowerCase() === "false") {
    console.log("[boost-cron] Đã tắt (BOOST_CRON_ENABLED=false)");
    return null;
  }

  const parsed = Number(process.env.BOOST_CRON_INTERVAL_MS);
  const intervalMs = Number.isFinite(parsed) && parsed >= 10000 ? parsed : 60000;

  const tick = () => {
    runDailyBoostCharges()
      .then((summary) => {
        if (summary.charged || summary.stopped) {
          console.log("[boost-cron]", JSON.stringify(summary));
        }
      })
      .catch((error) => console.error("[boost-cron]", error.message));
  };

  timer = setInterval(tick, intervalMs);
  timer.unref?.();
  const firstTick = setTimeout(tick, 3000);
  firstTick.unref?.();

  console.log(`[boost-cron] Scheduler đẩy tin theo ngày chạy mỗi ${intervalMs}ms`);
  return timer;
};

export const stopBoostScheduler = () => {
  if (timer) clearInterval(timer);
  timer = null;
};
