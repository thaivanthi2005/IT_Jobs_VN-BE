/**
 * Trả về cấu hình Cookie chuẩn hóa cho toàn bộ Backend.
 * Production luôn bật Secure, không cho Origin/Referer hạ cấp cookie.
 * Development dùng HTTP và cookie host-only để chạy localhost.
 */
export const getCookieOptions = (customMaxAge) => {
  const isProd = process.env.NODE_ENV === "production";
  const domain = isProd ? (process.env.COOKIE_DOMAIN || ".devjobs.click") : undefined;

  const options = {
    httpOnly: true,
    secure: isProd,
    sameSite: "lax",
    path: "/",
  };

  if (customMaxAge !== undefined) {
    options.maxAge = customMaxAge;
  }

  if (domain) {
    options.domain = domain;
  }

  return options;
};
