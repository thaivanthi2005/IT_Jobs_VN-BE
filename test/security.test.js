import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, test } from "node:test";
import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import multer from "multer";
import { createCsrfProtection } from "../middleware/csrf.middleware.js";
import { isAllowedOrigin } from "../config/security.js";
import { getCookieOptions } from "../helper/cookie.helper.js";
import authRoutes from "../router/auth.route.js";
import { detailCV } from "../controller/company.controller.js";
import CV from "../model/cv.model.js";
import Job from "../model/job.model.js";

const env = { NODE_ENV: "development", JWT_SECRET: "test-only-csrf-secret-32-random-bytes" };
let server;
let base;
let writes = 0;
const app = express();
app.use(cors({
  origin: (origin, done) => done(null, !origin || isAllowedOrigin(origin, env)),
  credentials: true,
  allowedHeaders: ["Content-Type", "X-CSRF-Token"],
}));
app.use(cookieParser());
app.use(express.json());
const csrf = createCsrfProtection(env);
app.get("/auth/csrf", csrf.csrfToken);
app.use(csrf.protect);
app.use("/auth", authRoutes);
app.post("/upload", multer().single("file"), (req, res) => {
  writes += 1;
  res.json({ bytes: req.file.size, description: req.body.description });
});
app.all("/mutation", (req, res) => {
  writes += 1;
  res.json({ code: "success" });
});
app.use((error, req, res, next) => res.status(error.status || 500).json({ errorCode: error.code }));

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

const jarHeader = (jar) => [...jar].map(([key, value]) => `${key}=${value}`).join("; ");
const store = (jar, response) => {
  for (const raw of response.headers.getSetCookie()) {
    const [pair] = raw.split(";");
    const index = pair.indexOf("=");
    const key = pair.slice(0, index);
    const value = pair.slice(index + 1);
    if (value) jar.set(key, value); else jar.delete(key);
  }
};
const handshake = async (jar = new Map()) => {
  const response = await fetch(`${base}/auth/csrf`, { headers: { Cookie: jarHeader(jar) } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  store(jar, response);
  return { jar, token: (await response.json()).csrfToken };
};
const mutate = (jar, token, method = "POST", extraHeaders = {}) => fetch(`${base}/mutation`, {
  method,
  headers: { Cookie: jarHeader(jar), ...(token ? { "X-CSRF-Token": token } : {}), ...extraHeaders },
});

test("reject missing/header-only/cookie-only/tampered CSRF without side effects", async () => {
  const { jar, token } = await handshake();
  const beforeWrites = writes;
  for (const [cookies, header] of [[new Map(), ""], [new Map(), token], [jar, ""], [jar, `${token}bad`]]) {
    const response = await mutate(cookies, header);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).errorCode, "EBADCSRFTOKEN");
  }
  const forged = new Map(jar);
  const fakeToken = `${"a".repeat(64)}.${"b".repeat(64)}`;
  forged.set("itjobs.csrf", fakeToken);
  assert.equal((await mutate(forged, fakeToken)).status, 403);
  assert.equal(writes, beforeWrites);
});

test("require valid CSRF for every mutation method, even without Origin", async () => {
  const { jar, token } = await handshake();
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.equal((await mutate(jar, "", method)).status, 403);
    assert.equal((await mutate(jar, token, method)).status, 200);
  }
});

test("reject malicious Origin/Referer even with a valid token", async () => {
  const { jar, token } = await handshake();
  const beforeWrites = writes;
  for (const headers of [
    { Origin: "https://attacker.invalid" },
    { Origin: "null" },
    { Referer: "https://attacker.invalid/form" },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    assert.equal((await mutate(jar, token, "POST", headers)).status, 403);
  }
  assert.equal(writes, beforeWrites);
  assert.equal((await mutate(jar, token, "POST", { Origin: "http://localhost:3000" })).status, 200);
});

test("tokens are browser/session bound; renew after login, 2FA or password-reset cookie changes", async () => {
  const first = await handshake();
  const other = await handshake();
  const stolen = new Map(other.jar);
  stolen.set("itjobs.csrf", first.jar.get("itjobs.csrf"));
  assert.equal((await mutate(stolen, first.token)).status, 403);
  for (const cookie of ["pending2fa", "token", "resetToken"]) {
    first.jar.set(cookie, `new-${cookie}`);
    assert.equal((await mutate(first.jar, first.token)).status, 403);
    first.token = (await handshake(first.jar)).token;
    assert.equal((await mutate(first.jar, first.token)).status, 200);
  }
  const stable = await handshake(first.jar);
  assert.equal(stable.token, first.token, "multiple tabs must reuse the current valid token");
});

test("multipart CSRF is checked before file handling; valid file data remains intact", async () => {
  const { jar, token } = await handshake();
  const body = () => {
    const form = new FormData();
    form.set("file", new Blob(["test file"]), "test.pdf");
    form.set("description", "CV test");
    return form;
  };
  assert.equal((await fetch(`${base}/upload`, { method: "POST", body: body() })).status, 403);
  const response = await fetch(`${base}/upload`, {
    method: "POST", body: body(), headers: { Cookie: jarHeader(jar), "X-CSRF-Token": token },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { bytes: 9, description: "CV test" });
});

test("GET/HEAD logout cannot clear cookies; POST logout needs CSRF", async () => {
  const { jar, token } = await handshake();
  jar.set("unrelated", "cookie");
  for (const method of ["GET", "HEAD"]) {
    const response = await fetch(`${base}/auth/logout`, { method, headers: { Cookie: jarHeader(jar) } });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("allow"), "POST");
    assert.equal(response.headers.getSetCookie().length, 0);
  }
  assert.equal((await fetch(`${base}/auth/logout`, { method: "POST" })).status, 403);
  const response = await fetch(`${base}/auth/logout`, {
    method: "POST", headers: { Cookie: jarHeader(jar), "X-CSRF-Token": token },
  });
  assert.equal((await response.json()).code, "success");
  assert.ok(response.headers.getSetCookie().some((cookie) => cookie.startsWith("token=;")));
});

test("production allowlist has no automatic localhost exception; cookies cannot be downgraded", () => {
  const production = { NODE_ENV: "production", CORS_ORIGIN: "https://devjobs.click" };
  assert.equal(isAllowedOrigin("https://devjobs.click", production), true);
  for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000", "https://localhost.attacker.invalid"]) {
    assert.equal(isAllowedOrigin(origin, production), false);
  }
  const old = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const options = getCookieOptions(1000, { headers: { origin: "https://localhost.attacker.invalid" } });
    assert.equal(options.secure, true);
    assert.equal(options.httpOnly, true);
    assert.equal(options.sameSite, "lax");
    const csrfProduction = createCsrfProtection({ ...production, JWT_SECRET: env.JWT_SECRET });
    const issued = [];
    csrfProduction.csrfToken({ cookies: {} }, {
      cookie: (name, value, cookieOptions) => issued.push({ name, ...cookieOptions }),
      set() {}, vary() {}, json() {},
    });
    assert.equal(issued.length, 2);
    for (const cookie of issued) {
      assert.ok(cookie.name.startsWith("__Host-"));
      assert.equal(cookie.secure, true);
      assert.equal(cookie.httpOnly, true);
      assert.equal(cookie.domain, undefined);
    }
  } finally {
    if (old === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = old;
  }
});

test("allowed CORS preflight supports X-CSRF-Token", async () => {
  const response = await fetch(`${base}/mutation`, {
    method: "OPTIONS", headers: {
      Origin: "http://localhost:3000",
      "Access-Control-Request-Method": "PATCH",
      "Access-Control-Request-Headers": "X-CSRF-Token,Content-Type",
    },
  });
  assert.equal(response.status, 204);
  assert.match(response.headers.get("access-control-allow-headers"), /X-CSRF-Token/i);
});

test("CV GET is read-only; marking viewed still requires job ownership", async () => {
  const saved = { cv: CV.findOne, job: Job.findOne, update: CV.updateOne };
  const cvId = "507f1f77bcf86cd799439011";
  const jobId = "507f1f77bcf86cd799439012";
  const companyId = "507f1f77bcf86cd799439013";
  let updates = 0;
  let allowed = true;
  CV.findOne = async () => ({ jobId, fullName: "Test candidate", email: "test@example.invalid" });
  Job.findOne = async (filter) => {
    assert.equal(filter.companyId, companyId);
    return allowed ? { id: jobId, title: "Test job" } : null;
  };
  CV.updateOne = async () => { updates += 1; };
  const visit = async (method) => {
    let response;
    await detailCV({ method, account: { id: companyId }, params: { id: cvId } }, { json: (data) => { response = data; } });
    return response;
  };
  try {
    assert.equal((await visit("GET")).code, "success");
    assert.equal(updates, 0);
    assert.equal((await visit("PATCH")).code, "success");
    assert.equal(updates, 1);
    allowed = false;
    assert.equal((await visit("PATCH")).code, "error");
    assert.equal(updates, 1);
  } finally {
    CV.findOne = saved.cv;
    Job.findOne = saved.job;
    CV.updateOne = saved.update;
  }
});
