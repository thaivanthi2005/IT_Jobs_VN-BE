/**
 * Test tích hợp middleware sanitizeRequest trên request thật của Express.
 * Chạy: node test/xss.middleware.test.js
 */
import assert from "node:assert";
import express from "express";
import { sanitizeRequest, sanitizeParams } from "../middleware/sanitize.middleware.js";

const log = (t) => console.log(t);
let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    log(`  PASS  ${name}`);
  } catch (error) {
    log(`  FAIL  ${name}`);
    log(`        ${error.message}`);
    process.exitCode = 1;
  }
};

const app = express();
app.use(express.json());
app.use(sanitizeRequest);
app.all("/echo", (req, res) => {
  res.json({ body: req.body, query: req.query });
});
app.get("/j/:id", sanitizeParams, (req, res) => res.json({ id: req.params.id }));

const server = app.listen(0);
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const get = async (path) => (await fetch(base + path)).json();
const post = async (path, body) =>
  (
    await fetch(base + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  ).json();

const DANGEROUS = /<script|javascript:|onerror\s*=|onload\s*=|onclick\s*=|<iframe|<svg|<math/i;

log("[1] Body chứa XSS bị lọc");
const bodyCases = [
  { field: "<script>alert(1)</script>" },
  { field: "<img src=x onerror=alert(1)>" },
  { nested: { deep: "<svg/onload=alert(1)>" } },
  { list: ["<iframe src=javascript:alert(1)>", "bình thường"] },
];
for (const payload of bodyCases) {
  const json = await post("/echo", payload);
  const text = JSON.stringify(json.body);
  test(`body ${JSON.stringify(payload).slice(0, 40)}`, () => {
    assert.ok(!DANGEROUS.test(text), `còn mã: ${text}`);
  });
}

log("\n[2] Query string (reflected XSS) bị lọc");
const queryCases = [
  "/echo?keyword=<script>alert(1)</script>",
  "/echo?keyword=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E",
  "/echo?city=<svg/onload=alert(1)>",
  "/echo?utm=<iframe%20src%3Djavascript%3Aalert(1)>",
];
for (const path of queryCases) {
  const json = await get(path);
  const text = JSON.stringify(json.query);
  test(`query ${path.slice(0, 45)}`, () => {
    assert.ok(!DANGEROUS.test(text), `còn mã: ${text}`);
  });
}

log("\n[3] Route params cũng bị lọc");
const rawParam = `<script>alert(1)</script>`;
const json = await get("/j/" + encodeURIComponent(rawParam));
test("params: script tag bị bỏ", () => {
  assert.ok(!DANGEROUS.test(json.id), `còn mã: ${json.id}`);
  assert.notStrictEqual(json.id, undefined);
});

log("\n[4] Không phá dữ liệu hợp lệ");
const ok = await post("/echo", {
  fullName: "Nguyễn Văn Ước",
  phone: "0987654321",
  description: "Lương > 1000$ & thưởng <tháng 13>",
  technologies: "ReactJS,NodeJS,MongoDB",
});
test("giữ tiếng Việt có dấu", () => {
  assert.strictEqual(ok.body.fullName, "Nguyễn Văn Ước");
});
test("giữ số điện thoại", () => {
  assert.strictEqual(ok.body.phone, "0987654321");
});
test("giữ nội dung có & > (không phải thẻ)", () => {
  assert.ok(ok.body.description.includes("Lương > 1000$ & thưởng"));
});
test("giữ danh sách công nghệ", () => {
  assert.strictEqual(ok.body.technologies, "ReactJS,NodeJS,MongoDB");
});

log("\n[5] NoSQL Injection qua body vẫn bị chặn");
const nosql = await post("/echo", { email: { $ne: null }, password: "x" });
test("$ne bị xoá khỏi body", () => {
  assert.ok(
    !JSON.stringify(nosql.body).includes("$ne"),
    JSON.stringify(nosql.body)
  );
});

log(`\n${passed} test PASS\n`);
server.close();
