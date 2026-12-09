/**
 * Middleware xác thực Cloudflare Turnstile Captcha
 * Chống bot và spam đăng ký tài khoản liên tục.
 */
export const verifyTurnstile = async (req, res, next) => {
  /* Không được có giá trị mặc định ở đây. Secret Turnstile là bí mật server-side:
     ghi thẳng vào code nghĩa là ai đọc repo cũng giả được response captcha và
     bypass toàn bộ chống bot. Thiếu biến môi trường thì từ chối đăng ký, giống
     cách index.js đang xử lý với JWT_SECRET (fail closed). */
  const secretKey = process.env.TURNSTILE_SECRET_KEY;

  if (!secretKey) {
    console.error("[Turnstile] Thiếu biến môi trường TURNSTILE_SECRET_KEY!");
    return res.json({
      code: "error",
      message: "Không thể xác thực Captcha. Vui lòng thử lại sau!",
    });
  }

  const token =
    req.body.turnstileToken ||
    req.body["cf-turnstile-response"] ||
    req.headers["cf-turnstile-response"];

  if (!token) {
    return res.json({
      code: "error",
      // Câu trung tính: middleware này dùng cho cả đăng ký và quên mật khẩu
      message: "Vui lòng hoàn thành xác minh Captcha trước khi tiếp tục!",
    });
  }

  try {
    const remoteIp =
      req.headers["cf-connecting-ip"] ||
      req.headers["x-forwarded-for"]?.split(",")[0]?.trim() ||
      req.socket?.remoteAddress;

    const formData = new URLSearchParams();
    formData.append("secret", secretKey);
    formData.append("response", token);
    if (remoteIp) {
      formData.append("remoteip", remoteIp);
    }

    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      {
        method: "POST",
        body: formData,
      }
    );

    const outcome = await response.json();

    if (!outcome.success) {
      console.warn("[Turnstile] Validation failed:", outcome);
      return res.json({
        code: "error",
        message: "Xác thực Captcha không hợp lệ hoặc đã hết hạn, vui lòng thử lại!",
      });
    }

    next();
  } catch (error) {
    console.error("[Turnstile] Error verifying token with Cloudflare:", error);
    return res.json({
      code: "error",
      message: "Không thể kết nối máy chủ xác thực Captcha. Vui lòng thử lại sau!",
    });
  }
};

