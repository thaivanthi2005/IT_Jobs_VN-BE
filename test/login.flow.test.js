/**
 * Test tích hợp LUỒNG ĐĂNG NHẬP (2 bước: mật khẩu + OTP email).
 *
 * Chạy: node test/login.flow.test.js
 * (hoặc) BASE=http://localhost:4000 node test/login.flow.test.js  — dùng server đang chạy
 *
 * Script tự:
 *  - spawn `index.js` ở cổng riêng (mặc định 4311) để không đụng server dev và
 *    không dùng chung bộ đếm rate-limit của server đó;
 *  - tạo tài khoản test trực tiếp trong MongoDB (email có tiền tố login.test.*);
 *  - chạy từng bước của luồng login và in PASS/FAIL;
 *  - xoá sạch tài khoản + bản ghi OTP và kill server ở cuối.
 *
 * Không dùng framework test ngoài (giữ như test/xss.*.test.js).
 */
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import AccountUser from "../model/account-user.model.js";
import AccountCompany from "../model/account-company.model.js";
import ForgotPassword from "../model/forgot-password.model.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(ROOT, ".env") });

const REPORT = [];
const log = (text = "") => {
  console.log(text);
  REPORT.push(text);
};

let passed = 0;
let failed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    log(`  PASS  ${name}`);
  } catch (error) {
    failed += 1;
    process.exitCode = 1;
    log(`  FAIL  ${name}`);
    log(`        ${error.message}`);
  }
};

/* ---------- server ---------- */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let child = null;
let base = process.env.BASE || "";

const startServer = async () => {
  if (base) return base;
  const port = process.env.TEST_PORT || "4311";
  child = spawn(process.execPath, ["index.js"], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: "development", COOKIE_DOMAIN: "", PORT: port },
    stdio: "ignore",
  });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${base}/auth/check`);
      if (res.ok) return base;
    } catch {
      /* server chưa lên */
    }
    await sleep(500);
  }
  throw new Error("Server test không khởi động được (kiểm tra DATABASE / .env)");
};

/* ---------- cookie jar + HTTP ---------- */
const jar = new Map();

const storeCookies = (res) => {
  const list = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = raw.split(";")[0];
    const index = pair.indexOf("=");
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (!value) jar.delete(name);
    else jar.set(name, value);
  }
};

const cookieHeader = (authCookies = true) =>
  [...jar.entries()]
    .filter(([name]) => authCookies || !["token", "pending2fa", "resetToken"].includes(name))
    .map(([name, value]) => `${name}=${value}`).join("; ");

const request = async (pathName, { method = "GET", body, authCookies = true } = {}) => {
  let csrfToken;
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const response = await fetch(`${base}/auth/csrf`, { headers: { Cookie: cookieHeader(authCookies), Origin: base } });
    storeCookies(response);
    csrfToken = (await response.json()).csrfToken;
    assert.ok(csrfToken, "không nhận được CSRF token");
  }
  const res = await fetch(`${base}${pathName}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(jar.size ? { Cookie: cookieHeader(authCookies) } : {}),
      ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      /* Test server chạy development, cookie host-only, HTTP localhost. */
      Origin: base,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  storeCookies(res);
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
};

/* ---------- dữ liệu test ---------- */
const stamp = Date.now();
const USER_EMAIL = `login.test.user.${stamp}@example.com`;
const USER_LOCK_EMAIL = `login.test.lock.${stamp}@example.com`;
const USER_LEGACY_EMAIL = `login.test.legacy.${stamp}@example.com`;
const COMPANY_EMAIL = `login.test.company.${stamp}@example.com`;
const PASSWORD = "Test@12345";
const LEGACY_PASSWORD = "Myjavascript:pass1";
const OTP_CORRECT = "13572468";

const seed = async () => {
  await mongoose.connect(process.env.DATABASE);
  const hash = await bcrypt.hash(PASSWORD, 10);
  const legacyHash = await bcrypt.hash(LEGACY_PASSWORD, 10);

  await AccountUser.create({ fullName: "Login Test User", email: USER_EMAIL, password: hash });
  await AccountUser.create({ fullName: "Login Test Lock", email: USER_LOCK_EMAIL, password: hash });
  /* Tài khoản "cũ": mật khẩu chứa chuỗi bị sanitize coi là scheme nguy hiểm */
  await AccountUser.create({
    fullName: "Login Test Legacy",
    email: USER_LEGACY_EMAIL,
    password: legacyHash,
  });
  await AccountCompany.create({ companyName: "Login Test Co", email: COMPANY_EMAIL, password: hash });
};

const cleanup = async () => {
  const emails = [USER_EMAIL, USER_LOCK_EMAIL, USER_LEGACY_EMAIL, COMPANY_EMAIL];
  await AccountUser.deleteMany({ email: { $in: emails } }).catch(() => {});
  await AccountCompany.deleteMany({ email: { $in: emails } }).catch(() => {});
  await ForgotPassword.deleteMany({ email: { $in: emails } }).catch(() => {});
  await mongoose.disconnect().catch(() => {});
  if (child) {
    child.kill();
    child = null;
  }
};

/* ---------- chạy ---------- */
const run = async () => {
  await seed();
  await startServer();
  log(`\nServer test: ${base}\nTài khoản test: ${USER_EMAIL} / ${PASSWORD}\n`);

  /* ===== ỨNG VIÊN ===== */
  log("[1] Đăng nhập ứng viên — sai mật khẩu");
  const badPass = await request("/user/login", {
    method: "POST",
    body: { email: USER_EMAIL, password: "SaiMatKhau@1" },
  });
  test("sai mật khẩu => code=error", () => {
    assert.strictEqual(badPass.json?.code, "error");
  });
  test("không phát cookie phiên khi sai mật khẩu", () => {
    assert.strictEqual(jar.has("token"), false);
  });

  log("\n[2] Đăng nhập ứng viên — đúng mật khẩu (bước 1/2)");
  jar.clear();
  const step1 = await request("/user/login", {
    method: "POST",
    body: { email: USER_EMAIL, password: PASSWORD },
  });
  test("đúng mật khẩu => code=success", () => {
    assert.strictEqual(step1.json?.code, "success");
  });
  test("BE yêu cầu bước 2 (requires2FA = true)", () => {
    assert.strictEqual(step1.json?.requires2FA, true);
  });
  test("bước 1 KHÔNG phát cookie phiên `token`", () => {
    assert.strictEqual(jar.has("token"), false, "cookie token đã bị phát quá sớm");
  });
  test("bước 1 có phát cookie tạm `pending2fa`", () => {
    assert.strictEqual(jar.has("pending2fa"), true);
  });

  log("\n[3] LỖI FE: sau khi redirect về trang chủ, người dùng CÓ đăng nhập không?");
  const checkWithPending = await request("/auth/check");
  log(`  -> /auth/check với cookie pending2fa: ${JSON.stringify(checkWithPending.json)}`);
  test("cookie pending2fa KHÔNG phải phiên đăng nhập (đúng thiết kế)", () => {
    assert.strictEqual(checkWithPending.json?.code, "error");
  });
  log(
    '  KẾT LUẬN: FormLogin.tsx redirect về "/" ngay sau bước 1 => người dùng về trang chủ\n' +
      "            ở trạng thái CHƯA đăng nhập (header vẫn hiện nút Đăng nhập)."
  );

  log("\n[4] Bước 2 — nhập OTP sai");
  const wrongOtp = await request("/user/verify-2fa", {
    method: "POST",
    body: { otp: "00000000" },
  });
  test("OTP sai => code=error", () => {
    assert.strictEqual(wrongOtp.json?.code, "error");
  });

  log("\n[5] Bước 2 — nhập OTP đúng (chèn mã biết trước vào DB)");
  await ForgotPassword.deleteMany({ email: USER_EMAIL, purpose: "login-2fa" });
  await ForgotPassword.create({
    email: USER_EMAIL,
    purpose: "login-2fa",
    otpHash: await bcrypt.hash(OTP_CORRECT, 10),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });
  const okOtp = await request("/user/verify-2fa", {
    method: "POST",
    body: { otp: OTP_CORRECT },
  });
  test("OTP đúng => code=success", () => {
    assert.strictEqual(okOtp.json?.code, "success");
  });
  test("OTP đúng => phát cookie phiên `token`", () => {
    assert.strictEqual(jar.has("token"), true);
  });
  test("OTP đúng => xoá cookie tạm `pending2fa`", () => {
    assert.strictEqual(jar.has("pending2fa"), false);
  });

  log("\n[6] Phiên sau 2FA dùng được");
  const checkOk = await request("/auth/check");
  test("/auth/check với token => code=success", () => {
    assert.strictEqual(checkOk.json?.code, "success");
  });
  test("/auth/check trả infoUser", () => {
    assert.ok(checkOk.json?.infoUser?.email === USER_EMAIL, "thiếu infoUser");
  });

  log("\n[7] Mã OTP chỉ dùng một lần");
  const reuse = await request("/user/verify-2fa", {
    method: "POST",
    body: { otp: OTP_CORRECT },
  });
  test("dùng lại mã cũ => bị từ chối", () => {
    assert.strictEqual(reuse.json?.code, "error");
  });

  log("\n[8] Không có cookie pending2fa thì không gọi được bước 2");
  jar.delete("pending2fa");
  const noPending = await request("/user/verify-2fa", {
    method: "POST",
    body: { otp: "11112222" },
  });
  test("thiếu cookie tạm => code=error", () => {
    assert.strictEqual(noPending.json?.code, "error");
  });

  log("\n[9] Khoá tài khoản sau 5 lần sai liên tiếp");
  jar.clear();
  let lockedMessage = "";
  for (let i = 0; i < 5; i += 1) {
    const res = await request("/user/login", {
      method: "POST",
      body: { email: USER_LOCK_EMAIL, password: "SaiMatKhau@1" },
    });
    lockedMessage = `${res.json?.message ?? ""}`;
  }
  test("lần sai thứ 5 => thông báo khoá tài khoản", () => {
    assert.match(lockedMessage, /tạm bị khoá/i);
  });
  const lockedRightPass = await request("/user/login", {
    method: "POST",
    body: { email: USER_LOCK_EMAIL, password: PASSWORD },
  });
  test("đang bị khoá thì mật khẩu ĐÚNG vẫn bị chặn", () => {
    assert.match(`${lockedRightPass.json?.message ?? ""}`, /tạm bị khoá/i);
  });

  log("\n[10] OTP hết hạn / chưa tồn tại");
  jar.clear();
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  await ForgotPassword.deleteMany({ email: USER_EMAIL, purpose: "login-2fa" });
  const noRecord = await request("/user/verify-2fa", {
    method: "POST",
    body: { otp: "99998888" },
  });
  test("không còn bản ghi OTP => code=error", () => {
    assert.strictEqual(noRecord.json?.code, "error");
  });

  /* ===== NHÀ TUYỂN DỤNG ===== */
  log("\n[11] Đăng nhập nhà tuyển dụng");
  jar.clear();
  const companyStep1 = await request("/company/login", {
    method: "POST",
    body: { email: COMPANY_EMAIL, password: PASSWORD },
  });
  test("company đúng mật khẩu => requires2FA = true", () => {
    assert.strictEqual(companyStep1.json?.requires2FA, true);
  });
  await ForgotPassword.deleteMany({ email: COMPANY_EMAIL, purpose: "login-2fa" });
  await ForgotPassword.create({
    email: COMPANY_EMAIL,
    purpose: "login-2fa",
    otpHash: await bcrypt.hash(OTP_CORRECT, 10),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });
  const companyStep2 = await request("/company/verify-2fa", {
    method: "POST",
    body: { otp: OTP_CORRECT },
  });
  test("company OTP đúng => code=success", () => {
    assert.strictEqual(companyStep2.json?.code, "success");
  });
  const companyCheck = await request("/auth/check");
  test("/auth/check trả infoCompany", () => {
    assert.ok(companyCheck.json?.infoCompany?.email === COMPANY_EMAIL, "thiếu infoCompany");
  });

  log("\n[12] Chéo role: token công ty không dùng được ở API ứng viên");
  const crossRole = await request("/user/cv/list");
  test("/user/cv/list với token company => error", () => {
    assert.strictEqual(crossRole.json?.code, "error");
  });

  /* ===== SANITIZE KHÔNG ĐƯỢC ĐỤNG VÀO MẬT KHẨU ===== */
  log("\n[13] Mật khẩu chứa chuỗi giống scheme nguy hiểm vẫn đăng nhập được");
  jar.clear();
  const legacy = await request("/user/login", {
    method: "POST",
    body: { email: USER_LEGACY_EMAIL, password: LEGACY_PASSWORD },
  });
  log(`  -> mật khẩu gốc:              ${JSON.stringify(LEGACY_PASSWORD)}`);
  log(`  -> kết quả login:             ${JSON.stringify(legacy.json)}`);
  test("mật khẩu đúng (chứa 'javascript:') => qua được bước 1", () => {
    assert.strictEqual(legacy.json?.code, "success", "mật khẩu bị sanitize làm hỏng");
    assert.strictEqual(legacy.json?.requires2FA, true);
  });

  log("\n[14] Gọi quên mật khẩu trong lúc đang chờ OTP đăng nhập");
  const beforeOtp = await ForgotPassword.countDocuments({ email: USER_LEGACY_EMAIL, purpose: "login-2fa" });
  await request("/auth/forgot-password", {
    method: "POST",
    body: { email: USER_LEGACY_EMAIL, role: "user" },
  });
  const afterOtp = await ForgotPassword.countDocuments({ email: USER_LEGACY_EMAIL, purpose: "login-2fa" });
  log(`  -> bản ghi OTP login trước: ${beforeOtp}, sau khi gọi forgot-password: ${afterOtp}`);
  test("forgot-password KHÔNG xoá mã OTP đang chờ đăng nhập", () => {
    assert.strictEqual(beforeOtp, 1);
    assert.strictEqual(afterOtp, 1, "mã đăng nhập bị xoá oan");
  });

  log("\n[15] OTP phải giữ nguyên chuỗi số khi qua middleware sanitize");
  jar.clear();
  await ForgotPassword.deleteMany({ email: USER_EMAIL, purpose: "login-2fa" });
  await ForgotPassword.create({
    email: USER_EMAIL,
    purpose: "login-2fa",
    otpHash: await bcrypt.hash(OTP_CORRECT, 10),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  /* ghi đè mã vừa tạo bằng mã biết trước để chắc chắn verify đúng */
  await ForgotPassword.deleteMany({ email: USER_EMAIL, purpose: "login-2fa" });
  await ForgotPassword.create({
    email: USER_EMAIL,
    purpose: "login-2fa",
    otpHash: await bcrypt.hash(OTP_CORRECT, 10),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });
  const otpAfterLogin = await request("/user/verify-2fa", {
    method: "POST",
    body: { otp: ` ${OTP_CORRECT} ` },
  });
  test("OTP có khoảng trắng thừa vẫn xác minh đúng (không bị cắt ký tự)", () => {
    assert.strictEqual(otpAfterLogin.json?.code, "success");
  });

  log("\n[16] Cooldown gửi lại mã: đăng nhập lần 2 không tạo mã mới");
  jar.clear();
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  const firstOtpDoc = await ForgotPassword.findOne({ email: USER_EMAIL, purpose: "login-2fa" }).lean();
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  const secondOtpDoc = await ForgotPassword.findOne({ email: USER_EMAIL, purpose: "login-2fa" }).lean();
  test("đăng nhập lại ngay không phát mã mới (chống spam mail)", () => {
    assert.ok(firstOtpDoc?._id, "lần 1 không có mã");
    assert.ok(secondOtpDoc?._id, "lần 2 không có mã");
    assert.strictEqual(
      `${firstOtpDoc._id}`,
      `${secondOtpDoc._id}`,
      "mã bị tạo lại => cooldown không hoạt động"
    );
  });
  test("mã của lần đầu vẫn dùng được sau khi đăng nhập lại", () => {
    assert.ok(secondOtpDoc.expiresAt.getTime() > Date.now());
  });

  log("\n[17] /resend-2fa vẫn tạo mã mới dù đang trong cooldown (chủ động)");
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  const beforeResend = await ForgotPassword.findOne({ email: USER_EMAIL, purpose: "login-2fa" }).lean();
  const resendRes = await request("/user/resend-2fa", { method: "POST", body: {} });
  const afterResend = await ForgotPassword.findOne({ email: USER_EMAIL, purpose: "login-2fa" }).lean();
  test("resend-2fa => code=success", () => {
    assert.strictEqual(resendRes.json?.code, "success");
  });
  test("resend-2fa thay mã cũ bằng mã mới", () => {
    assert.ok(beforeResend?._id && afterResend?._id);
    assert.notStrictEqual(`${beforeResend._id}`, `${afterResend._id}`, "mã không được làm mới");
  });

  log("\n[19] Luồng quên mật khẩu KHÔNG được phá mã đăng nhập đang chờ");
  jar.clear();
  await ForgotPassword.deleteMany({ email: USER_EMAIL, purpose: "login-2fa" });
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  const loginOtpBefore = await ForgotPassword.countDocuments({ email: USER_EMAIL, purpose: "login-2fa" });
  await request("/auth/forgot-password", { method: "POST", body: { email: USER_EMAIL, role: "user" } });
  const loginOtpAfter = await ForgotPassword.countDocuments({ email: USER_EMAIL, purpose: "login-2fa" });
  const resetOtpCount = await ForgotPassword.countDocuments({ email: USER_EMAIL, purpose: "reset" });
  log(`  -> mã login: ${loginOtpBefore} -> ${loginOtpAfter}; mã reset: ${resetOtpCount}`);
  test("quên mật khẩu tạo mã reset riêng, không xoá mã login", () => {
    assert.strictEqual(loginOtpBefore, 1);
    assert.strictEqual(loginOtpAfter, 1, "mã login bị xoá");
    assert.strictEqual(resetOtpCount, 1, "không tạo được mã reset");
  });

  log("\n[20] Email trong luồng quên mật khẩu không phân biệt hoa/thường");
  jar.clear();
  const upperEmail = USER_EMAIL.toUpperCase().replace("EXAMPLE.COM", "Example.com");
  const forgotUpper = await request("/auth/forgot-password", {
    method: "POST",
    body: { email: upperEmail, role: "user" },
  });
  const resetForUpper = await ForgotPassword.countDocuments({
    email: USER_EMAIL,
    purpose: "reset",
  });
  test("gõ email HOA vẫn tìm đúng tài khoản (tạo được mã reset)", () => {
    assert.strictEqual(forgotUpper.json?.code, "success");
    assert.strictEqual(resetForUpper, 1, "không tạo mã reset -> email không được chuẩn hoá");
  });

  log("\n[22] Bước 2 nhận pendingToken trong body khi KHÔNG có cookie xác thực");
  jar.clear();
  await request("/user/login", { method: "POST", body: { email: USER_EMAIL, password: PASSWORD } });
  /* CSRF vẫn cần cookie trình duyệt, chỉ bỏ token/pending2fa/resetToken. */
  const noCookieLogin = await request("/user/login", {
    method: "POST",
    authCookies: false,
    body: { email: USER_EMAIL, password: PASSWORD },
  });
  const noCookieJson = noCookieLogin.json;
  await ForgotPassword.deleteMany({ email: USER_EMAIL, purpose: "login-2fa" });
  await ForgotPassword.create({
    email: USER_EMAIL,
    purpose: "login-2fa",
    otpHash: await bcrypt.hash(OTP_CORRECT, 10),
    expiresAt: new Date(Date.now() + 5 * 60 * 1000),
  });
  const bodyTokenRes = await request("/user/verify-2fa", {
    method: "POST",
    authCookies: false,
    body: { otp: OTP_CORRECT, pendingToken: noCookieJson.pendingToken },
  });
  const bodyTokenJson = bodyTokenRes.json;
  log(`  -> login có trả pendingToken: ${Boolean(noCookieJson.pendingToken)}`);
  log(`  -> verify không cookie: ${JSON.stringify(bodyTokenJson)}`);
  test("bước 1 trả pendingToken trong body", () => {
    assert.ok(noCookieJson.pendingToken, "thiếu pendingToken");
  });
  test("verify-2fa nhận pendingToken trong body => success", () => {
    assert.strictEqual(bodyTokenJson.code, "success");
  });

  log("\n[23] Không có token nào => phải báo hết hạn (không được mở cửa)");
  const noTokenAtAll = await request("/user/verify-2fa", {
    method: "POST",
    authCookies: false,
    body: { otp: OTP_CORRECT },
  });
  const noTokenJson = noTokenAtAll.json;
  test("không cookie + không pendingToken => error", () => {
    assert.strictEqual(noTokenJson.code, "error");
    assert.match(`${noTokenJson.message}`, /hết hạn|không hợp lệ/i);
  });

  log("\n[24] resend-2fa cũng nhận pendingToken trong body");
  const resendBodyLogin = await request("/user/login", {
    method: "POST",
    authCookies: false,
    body: { email: USER_EMAIL, password: PASSWORD },
  });
  const resendBodyJson = resendBodyLogin.json;
  const resendNoCookie = await request("/user/resend-2fa", {
    method: "POST",
    authCookies: false,
    body: { pendingToken: resendBodyJson.pendingToken },
  });
  const resendNoCookieJson = resendNoCookie.json;
  test("resend-2fa không cookie => success + trả token mới", () => {
    assert.strictEqual(resendNoCookieJson.code, "success");
    assert.ok(resendNoCookieJson.pendingToken, "thiếu token mới");
  });

  log("\n[25] Bảo vệ chống dò tài khoản ở /auth/forgot-password");
  const unknownEmail = await request("/auth/forgot-password", {
    method: "POST",
    body: { email: `khong.ton.tai.${stamp}@example.com`, role: "user" },
  });
  const unknownJson = unknownEmail.json;
  test("email không tồn tại vẫn trả code=success (không lộ danh sách khách hàng)", () => {
    assert.strictEqual(unknownJson.code, "success");
  });
};

try {
  await run();
} catch (error) {
  log(`\nLỖI CHẠY TEST: ${error.message}`);
  process.exitCode = 1;
} finally {
  log(`\n${passed} PASS / ${failed} FAIL\n`);
  await cleanup();
  fs.writeFileSync(path.join(ROOT, "test", "login.flow.result.txt"), REPORT.join("\n"), "utf8");
}
