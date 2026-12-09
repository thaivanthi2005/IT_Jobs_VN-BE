import { createHmac, randomBytes } from "node:crypto";
import { doubleCsrf } from "csrf-csrf";
import { isAllowedOrigin } from "../config/security.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Signed double-submit tokens, bound to this browser and its current auth cookies. */
export const createCsrfProtection = (env = process.env) => {
  const production = env.NODE_ENV === "production";
  const prefix = production ? "__Host-" : "";
  const browserCookie = `${prefix}itjobs.csrf-session`;
  const cookieOptions = {
    httpOnly: true,
    secure: production,
    sameSite: "lax",
    path: "/",
    maxAge: 24 * 60 * 60 * 1000,
    // Host-only cookies prevent another subdomain from injecting a CSRF cookie.
  };
  const getSecret = () => {
    const secret = env.CSRF_SECRET || env.JWT_SECRET;
    if (!secret) throw new Error("Thiếu secret cho CSRF!");
    return createHmac("sha256", secret).update("itjobs:csrf:v1").digest("hex");
  };
  const { generateCsrfToken, doubleCsrfProtection, invalidCsrfTokenError } = doubleCsrf({
    getSecret,
    cookieName: `${prefix}itjobs.csrf`,
    cookieOptions,
    getSessionIdentifier: (req) => JSON.stringify([
      req.cookies[browserCookie] || "",
      req.cookies.token || "",
      req.cookies.pending2fa || "",
      req.cookies.resetToken || "",
    ]),
    getCsrfTokenFromRequest: (req) => req.get("X-CSRF-Token"),
  });

  const csrfToken = (req, res) => {
    if (!/^[a-f0-9]{64}$/.test(req.cookies[browserCookie] || "")) {
      const browserId = randomBytes(32).toString("hex");
      req.cookies[browserCookie] = browserId;
      res.cookie(browserCookie, browserId, cookieOptions);
    }
    res.set("Cache-Control", "no-store");
    res.vary("Cookie");
    res.json({ code: "success", csrfToken: generateCsrfToken(req, res) });
  };

  const protect = (req, res, next) => {
    if (!SAFE_METHODS.has(req.method)) {
      let origin = req.get("Origin");
      if (!origin && req.get("Referer")) {
        try { origin = new URL(req.get("Referer")).origin; }
        catch { origin = "null"; }
      }
      if ((origin && !isAllowedOrigin(origin, env)) ||
          (!origin && req.get("Sec-Fetch-Site") === "cross-site")) {
        return res.status(403).json({
          code: "error", errorCode: "ORIGIN_FORBIDDEN",
          message: "Nguồn gửi yêu cầu không được phép!",
        });
      }
      if (!/^[a-f0-9]{64}$/.test(req.cookies[browserCookie] || "")) {
        return next(invalidCsrfTokenError);
      }
    }
    return doubleCsrfProtection(req, res, next);
  };

  return { csrfToken, protect };
};
