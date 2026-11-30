/**
 * Trả về cấu hình Cookie chuẩn hóa cho toàn bộ Backend.
 * - Tự động phát hiện request từ localhost/127.0.0.1 để tắt Secure và bỏ Domain,
 *   đảm bảo lưu được Cookie mượt mà trên môi trường dev local (HTTP).
 * - Trên Production (devjobs.click):
 *   Gán domain .devjobs.click và bật Secure: true để chia sẻ cookie giữa FE và BE.
 */
export const getCookieOptions = (customMaxAge, req) => {
  const origin =
    req?.headers?.origin ||
    req?.headers?.referer ||
    req?.headers?.host ||
    "";
  const isLocalRequest = /localhost|127\.0\.0\.1/i.test(origin);

  const isProd = process.env.NODE_ENV === "production" && !isLocalRequest;
  const domain = isLocalRequest
    ? undefined
    : (process.env.COOKIE_DOMAIN || (isProd ? ".devjobs.click" : undefined));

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
