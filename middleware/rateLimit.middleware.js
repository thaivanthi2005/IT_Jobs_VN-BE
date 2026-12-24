import rateLimit from "express-rate-limit";

const messageTooManyRequest = {
  code: "error",
  message: "Bạn đã gửi quá nhiều yêu cầu, vui lòng thử lại sau!",
};

// Giới hạn chung cho toàn bộ API (chống spam / DDoS mức cơ bản)
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 phút
  /* 300 là quá thấp cho SPA: mỗi lần đổi trang, `useAuth` gọi `/auth/check` một
     lần (và mỗi tab đang mở đều gọi), nên chỉ cần đi lại vài chục trang là chạm
     ngưỡng và toàn bộ API trả "Bạn đã gửi quá nhiều yêu cầu" — kể cả đăng nhập.
     Nới lên 2000 và bỏ qua `/auth/check` vì nó chỉ đọc trạng thái phiên. */
  limit: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const path = `${req.baseUrl || ""}${req.path || ""}`;
    return path === "/auth/check" || path.startsWith("/auth/check?");
  },
  message: messageTooManyRequest,
});

// Giới hạn riêng cho đăng nhập / đăng ký (chống brute-force mật khẩu)
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn đã thử quá nhiều lần, vui lòng thử lại sau 15 phút!",
  },
});

// Giới hạn cho các API upload file
export const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: messageTooManyRequest,
});

/**
 * Limiter cho `/auth/forgot-password`.
 *
 * Tách khỏi `authLimiter` vì mỗi request ở đây là một email thật được gửi đi:
 * dùng chung quota với đăng ký/đăng nhập thì vừa quên mật khẩu vài lần là không
 * đăng ký được nữa (và ngược lại). 10 lần / 15 phút đủ cho người gõ nhầm email
 * nhưng chặn được việc dùng endpoint này làm máy bắn mail.
 */
export const forgotPasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn đã yêu cầu gửi mã quá nhiều lần, vui lòng thử lại sau 15 phút!",
  },
});

/* Chặt hơn authLimiter: bước nhập OTP là bước dò 8 chữ số, và bước đặt lại mật
   khẩu là bước ghi vào DB. 10 lần / 15 phút đủ cho người gõ nhầm vài lần nhưng
   không đủ để brute force mã. */
export const resetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn đã thử quá nhiều lần, vui lòng thử lại sau 15 phút!",
  },
});

/**
 * Limiter RIÊNG cho đăng nhập (bước 1: kiểm mật khẩu).
 *
 * Trước đây /user/login và /user/register dùng chung `authLimiter`, nên vừa
 * đăng nhập sai vài lần là hết quota đăng ký (và ngược lại) — cộng với bộ đếm
 * theo tài khoản, người dùng thật bị khoá oan. Tách riêng giúp mỗi luồng có
 * ngân sách độc lập, trong khi vẫn chặn brute-force: 30 lần / 15 phút cho một
 * IP là đủ cho người gõ nhầm nhiều lần nhưng không đủ để dò mật khẩu.
 */
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn đã thử đăng nhập quá nhiều lần, vui lòng thử lại sau 15 phút!",
  },
});

/**
 * Limiter cho cổng phát phiên sau OTP (`/verify-2fa`) và gửi lại mã
 * (`/resend-2fa`) của CẢ hai role.
 *
 * Dùng chung một bộ đếm với `/auth/verify-otp` (quên mật khẩu) sẽ khiến thao
 * tác này ăn quota của thao tác kia. Tách một limiter riêng, nới lên 30 lần vì
 * người dùng thật thường phải gõ lại mã vài lần + bấm "gửi lại", nhưng vẫn quá
 * thấp để brute-force một mã 8 chữ số (10^8 khả năng).
 */
export const verifyOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn đã nhập mã quá nhiều lần, vui lòng đăng nhập lại sau ít phút!",
  },
});

/**
 * Limiter cho lời mời ứng tuyển của công ty.
 *
 * Mỗi lời mời là một thông báo tới ứng viên khác, nên cần chặn spam ngay cả khi
 * kẻ tấn công có tài khoản công ty hợp lệ. 30 lời mời / 15 phút đủ cho nhu cầu
 * tuyển dụng thật nhưng chặn được việc rà soát toàn bộ danh sách ứng viên.
 */
export const invitationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn đã gửi quá nhiều lời mời, vui lòng thử lại sau 15 phút!",
  },
});

/** Giới hạn thao tác ví credit: tạo đơn nạp VNPay / đẩy tin lên TOP. */
export const walletLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: "error",
    message: "Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút!",
  },
});
