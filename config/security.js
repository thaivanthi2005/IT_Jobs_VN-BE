/** Keep CORS and the CSRF origin check on the same allowlist. */
export const isAllowedOrigin = (origin, env = process.env) => {
  const defaults = env.NODE_ENV === "production"
    ? "https://devjobs.click,https://www.devjobs.click"
    : "http://localhost:3000";
  const allowed = (env.CORS_ORIGIN || defaults).split(",").map((value) => value.trim());

  return allowed.includes(origin) || (
    env.NODE_ENV !== "production" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  );
};
