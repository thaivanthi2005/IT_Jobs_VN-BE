import mongoose from "mongoose";
import Job from "../model/job.model.js";
import {
  BOOST_PACKAGES,
  DAY_MS,
  BOOST_REFUND_PERCENT,
  insufficientCreditMessage,
} from "../config/credits.js";
import { debitCredits, refundPrepaidBoost } from "../service/credit.service.js";
import { isJobBoosted, isJobExpired } from "../helper/job.helper.js";

const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const boostState = (job) => ({
  boosted: isJobBoosted(job),
  boostMode: job.boostMode || "none",
  boostStartedAt: job.boostStartedAt || null,
  boostUntil: job.boostUntil || null,
  autoRenewBoost: Boolean(job.autoRenewBoost),
  boostPackageDays: Number(job.boostPackageDays) || 0,
  boostCreditsPaid: Number(job.boostCreditsPaid) || 0,
});

/**
 * [POST] /company/job/boost/:id
 * Body: { packageId: "daily" | "prepaid7" | "prepaid30" }
 *
 * - daily: trừ ngay 15 credit cho ngày đầu, bật autoRenew để cron trừ tiếp mỗi ngày.
 * - prepaid7 / prepaid30: trừ trước toàn bộ credit, không tự gia hạn.
 *
 * Dùng findOneAndUpdate có điều kiện để "claim" trạng thái đẩy trước khi trừ tiền,
 * tránh 2 request đồng thời cùng đẩy 1 tin. Nếu trừ tiền thất bại thì hoàn tác claim.
 */
export const boostJob = async (req, res) => {
  try {
    const companyId = req.account?.id;
    const jobId = req.params.id;
    if (!isValidId(jobId)) {
      res.json({ code: "error", message: "Id không hợp lệ!" });
      return;
    }

    const pkg = BOOST_PACKAGES[`${req.body?.packageId ?? ""}`];
    if (!pkg) {
      res.json({ code: "error", message: "Gói đẩy tin không hợp lệ!" });
      return;
    }

    const now = new Date();
    const job = await Job.findOne({ _id: jobId, companyId });
    if (!job || job.status === "removed") {
      res.json({ code: "error", message: "Không tìm thấy công việc này!" });
      return;
    }
    if (isJobExpired(job, now)) {
      res.json({
        code: "error",
        message: "Tin tuyển dụng đã hết hạn, không thể đẩy lên TOP!",
      });
      return;
    }
    if (isJobBoosted(job, now)) {
      res.json({
        code: "error",
        message:
          "Tin đang được đẩy lên TOP. Vui lòng gỡ đẩy hiện tại trước khi đẩy lại!",
      });
      return;
    }

    const previousState = {
      boostMode: job.boostMode || "none",
      boostStartedAt: job.boostStartedAt || null,
      boostUntil: job.boostUntil || null,
      boostPackageDays: Number(job.boostPackageDays) || 0,
      boostCreditsPaid: Number(job.boostCreditsPaid) || 0,
      autoRenewBoost: Boolean(job.autoRenewBoost),
      lastBoostChargeAt: job.lastBoostChargeAt || null,
      boostExpiryNotifiedAt: job.boostExpiryNotifiedAt || null,
    };
    const boostUntil = new Date(now.getTime() + pkg.days * DAY_MS);

    const claimed = await Job.findOneAndUpdate(
      {
        _id: jobId,
        companyId,
        status: { $ne: "removed" },
        $or: [{ boostUntil: null }, { boostUntil: { $lte: now } }],
      },
      {
        $set: {
          boostMode: pkg.mode,
          boostStartedAt: now,
          boostUntil,
          boostPackageDays: pkg.days,
          boostCreditsPaid: pkg.credits,
          autoRenewBoost: pkg.autoRenew,
          lastBoostChargeAt: now,
          // Gói mới => cho phép gửi nhắc sắp hết hạn một lần nữa.
          boostExpiryNotifiedAt: null,
        },
        $inc: { boostChargeSeq: 1 },
      },
      { new: true }
    );

    if (!claimed) {
      res.json({
        code: "error",
        message: "Tin đang được đẩy lên TOP. Vui lòng tải lại trang và thử lại!",
      });
      return;
    }

    const seq = Number(claimed.boostChargeSeq) || 1;
    const isDaily = pkg.mode === "daily";
    let debit;
    try {
      debit = await debitCredits({
        companyId,
        credits: pkg.credits,
        type: isDaily ? "boost_daily" : "boost_prepaid",
        description: isDaily
          ? `Đẩy tin "${claimed.title}" lên TOP 1 ngày (ngày đầu)`
          : `Đẩy tin "${claimed.title}" lên TOP ${pkg.days} ngày`,
        idempotencyKey: `${isDaily ? "boost_daily" : "boost_prepaid"}:${jobId}:${seq}`,
        meta: {
          jobId,
          packageId: pkg.id,
          days: pkg.days,
          boostUntil,
        },
      });
    } catch (error) {
      // Không trừ được credit => trả job về trạng thái trước khi claim.
      await Job.updateOne(
        { _id: jobId, boostChargeSeq: seq },
        { $set: previousState, $inc: { boostChargeSeq: -1 } }
      ).catch(() => undefined);

      if (error?.code === "INSUFFICIENT_CREDITS") {
        res.json({
          code: "error",
          message: insufficientCreditMessage(
            pkg.credits,
            error.balance,
            `đẩy tin lên TOP (${pkg.name.toLowerCase()}, ${pkg.credits} credit)`
          ),
        });
        return;
      }
      throw error;
    }

    const message = isDaily
      ? `Đã đẩy tin lên TOP! Đã trừ ${pkg.credits} credit cho ngày đầu tiên. ` +
        `Hệ thống sẽ tự động trừ ${pkg.credits} credit/ngày cho tới khi bạn gỡ đẩy.`
      : `Đã đẩy tin lên TOP ${pkg.days} ngày! Đã trừ ${pkg.credits} credit.`;

    res.json({
      code: "success",
      message,
      balance: debit.balance,
      boost: boostState(claimed),
      package: {
        id: pkg.id,
        name: pkg.name,
        mode: pkg.mode,
        days: pkg.days,
        credits: pkg.credits,
      },
    });
  } catch (error) {
    console.error("[job-boost]", error);
    res.json({
      code: "error",
      message: "Không thể đẩy tin lên TOP. Vui lòng thử lại!",
    });
  }
};

/**
 * [DELETE] /company/job/boost/:id — gỡ đẩy tin nhưng vẫn giữ tin đăng.
 *
 * - Gói theo ngày: dừng gia hạn ngay, không hoàn (chưa trả trước).
 * - Gói trả trước: hoàn 50% giá trị những ngày chưa dùng vào ví credit.
 */
export const unboostJob = async (req, res) => {
  try {
    const companyId = req.account?.id;
    const jobId = req.params.id;
    if (!isValidId(jobId)) {
      res.json({ code: "error", message: "Id không hợp lệ!" });
      return;
    }

    const now = new Date();
    const job = await Job.findOne({ _id: jobId, companyId });
    if (!job || job.status === "removed") {
      res.json({ code: "error", message: "Không tìm thấy công việc này!" });
      return;
    }
    if (!isJobBoosted(job, now)) {
      res.json({ code: "error", message: "Tin hiện không được đẩy lên TOP!" });
      return;
    }

    // Claim trạng thái gỡ đẩy: chỉ 1 request thắng => không hoàn tiền 2 lần.
    const claimed = await Job.findOneAndUpdate(
      {
        _id: jobId,
        companyId,
        boostMode: job.boostMode || "none",
        boostUntil: job.boostUntil,
        boostStartedAt: job.boostStartedAt || null,
        autoRenewBoost: Boolean(job.autoRenewBoost),
      },
      {
        $set: {
          boostMode: "none",
          boostUntil: null,
          boostStartedAt: null,
          boostPackageDays: 0,
          boostCreditsPaid: 0,
          autoRenewBoost: false,
          boostExpiryNotifiedAt: null,
        },
        $inc: { boostChargeSeq: 1 },
      },
      { new: true }
    );

    if (!claimed) {
      res.json({
        code: "error",
        message: "Trạng thái đẩy tin vừa thay đổi. Vui lòng tải lại trang và thử lại!",
      });
      return;
    }

    let refund;
    try {
      refund = await refundPrepaidBoost({ job, now, reason: "unboost" });
    } catch (error) {
      // Hoàn credit thất bại (lỗi DB) => trả lại trạng thái đẩy tin để không mất tiền oan.
      await Job.updateOne(
        { _id: jobId, boostChargeSeq: claimed.boostChargeSeq },
        {
          $set: {
            boostMode: job.boostMode || "none",
            boostStartedAt: job.boostStartedAt || null,
            boostUntil: job.boostUntil || null,
            boostPackageDays: Number(job.boostPackageDays) || 0,
            boostCreditsPaid: Number(job.boostCreditsPaid) || 0,
            autoRenewBoost: Boolean(job.autoRenewBoost),
            boostExpiryNotifiedAt: job.boostExpiryNotifiedAt || null,
          },
          $inc: { boostChargeSeq: -1 },
        }
      ).catch(() => undefined);
      throw error;
    }

    let message = "Đã gỡ đẩy tin.";
    if (refund.refundCredits > 0) {
      message =
        `Đã gỡ đẩy tin. Hoàn ${refund.refundCredits} credit ` +
        `(50% giá trị ${refund.unusedDays} ngày chưa dùng; đã dùng ` +
        `${refund.usedDays}/${refund.packageDays} ngày).`;
    } else if (job.boostMode === "daily") {
      message = "Đã gỡ đẩy tin. Hệ thống đã dừng trừ credit hàng ngày.";
    }

    res.json({
      code: "success",
      message,
      balance: refund.balance,
      refund: {
        credits: refund.refundCredits,
        usedDays: refund.usedDays,
        unusedDays: refund.unusedDays,
        packageDays: refund.packageDays,
        packageCredits: refund.packageCredits,
        unusedValue: refund.unusedValue,
        percent: BOOST_REFUND_PERCENT,
      },
    });
  } catch (error) {
    console.error("[job-unboost]", error);
    res.json({
      code: "error",
      message: "Không thể gỡ đẩy tin. Vui lòng thử lại!",
    });
  }
};
