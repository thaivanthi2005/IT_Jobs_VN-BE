import rateLimit from "express-rate-limit";

const messageTooManyRequest = {
  code: "error",
  message: "Bạn đã gửi quá nhiều yêu cầu, vui lòng thử lại sau!",
};

// Giới hạn chung cho toàn bộ API (chống spam / DDoS mức cơ bản)
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 phút
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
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
