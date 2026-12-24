/** Các helper dùng chung cho trạng thái hiển thị / đẩy TOP của tin tuyển dụng. */

export const isJobBoosted = (job, now = new Date()) =>
  Boolean(job?.boostUntil && new Date(job.boostUntil).getTime() > now.getTime());

export const isJobExpired = (job, now = new Date()) =>
  Boolean(job?.expiresAt && new Date(job.expiresAt).getTime() <= now.getTime());

/**
 * Tin còn hiển thị công khai khi chưa bị gỡ và chưa hết hạn.
 * Tin cũ (trước khi có tính phí) không có `status`/`expiresAt` vẫn hiển thị bình thường.
 */
export const publicJobFilter = (now = new Date()) => ({
  status: { $ne: "removed" },
  $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }],
});

/**
 * Sắp xếp tin cho trang công khai:
 *  1. Tin đang đẩy TOP (`boostUntil > now`) lên trước.
 *  2. Trong nhóm đang đẩy: `boostStartedAt` mới hơn đứng trước.
 *  3. Còn lại: `createdAt` mới hơn đứng trước.
 */
export const sortJobsForPublicDisplay = (jobs = [], now = new Date()) => {
  const current = now instanceof Date ? now : new Date(now);
  return [...jobs].sort((a, b) => {
    const aBoosted = isJobBoosted(a, current);
    const bBoosted = isJobBoosted(b, current);
    if (aBoosted !== bBoosted) return aBoosted ? -1 : 1;
    if (aBoosted && bBoosted) {
      const startedDiff =
        new Date(b.boostStartedAt || 0).getTime() -
        new Date(a.boostStartedAt || 0).getTime();
      if (startedDiff !== 0) return startedDiff;
    }
    const createdDiff =
      new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    if (createdDiff !== 0) return createdDiff;
    return `${b._id || b.id || ""}`.localeCompare(`${a._id || a.id || ""}`);
  });
};

/** Trạng thái hiển thị cho chủ tin: active | expired (tin removed bị lọc khỏi danh sách). */
export const getEmployerJobStatus = (job, now = new Date()) => {
  if (job?.status === "removed") return "removed";
  return isJobExpired(job, now) ? "expired" : "active";
};
