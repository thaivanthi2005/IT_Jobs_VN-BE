/**
 * Khoá đăng nhập theo TÀI KHOẢN.
 *
 * Vì sao cần, khi đã có express-rate-limit?
 * Rate limit tính theo IP. Kẻ tấn công có botnet hoặc proxy pool thì mỗi IP chỉ
 * thử vài lần rồi đổi IP, rate limit không bao giờ chạm ngưỡng, nhưng một tài
 * khoản cụ thể vẫn bị dò hàng nghìn lần. Bộ đếm dưới đây gắn với chính tài khoản
 * nên không né được bằng cách đổi IP.
 */

export const MAX_LOGIN_ATTEMPTS = 5;
export const LOCK_DURATION_MS = 15 * 60 * 1000; // 15 phút

/** Số mili-giây còn bị khoá. 0 = không bị khoá. */
export const getLockRemainingMs = (account) => {
  const until = account?.lockUntil ? new Date(account.lockUntil).getTime() : 0;
  if (!Number.isFinite(until)) return 0;
  const remain = until - Date.now();
  return remain > 0 ? remain : 0;
};

/** Thông báo cho người dùng, kèm số phút còn lại (không dài dòng). */
export const buildLockMessage = (remainMs) => {
  const minutes = Math.max(1, Math.ceil(remainMs / 60000));
  return `Tài khoản đang tạm bị khoá do nhập sai quá nhiều lần. Vui lòng thử lại sau ${minutes} phút!`;
};

/**
 * Ghi nhận một lần đăng nhập sai.
 *
 * Chạm ngưỡng thì đặt `lockUntil` và đưa `loginAttempts` về 0: bộ đếm chỉ dùng
 * để quyết định có khoá hay không, còn thời gian khoá do `lockUntil` quyết định.
 * Nhờ vậy sau khi hết khoá, tài khoản có lại đủ ngần ấy lần thử.
 */
export const registerFailedLogin = async (Model, accountId) => {
  const record = await Model.findOne({ _id: accountId });
  if (!record) return { locked: false };

  const attempts = Number(record.loginAttempts ?? 0) + 1;

  if (attempts >= MAX_LOGIN_ATTEMPTS) {
    const lockUntil = new Date(Date.now() + LOCK_DURATION_MS);
    await Model.updateOne(
      { _id: accountId },
      { loginAttempts: 0, lockUntil }
    );
    return { locked: true, remainMs: LOCK_DURATION_MS };
  }

  await Model.updateOne({ _id: accountId }, { loginAttempts: attempts });
  return {
    locked: false,
    attempts,
    remainingBeforeLock: MAX_LOGIN_ATTEMPTS - attempts,
  };
};

/** Đăng nhập đúng thì xoá bộ đếm và mở khoá (nếu đã hết hạn khoá). */
export const clearLoginAttempts = async (Model, accountId) => {
  await Model.updateOne(
    { _id: accountId },
    { loginAttempts: 0, lockUntil: null }
  );
};
