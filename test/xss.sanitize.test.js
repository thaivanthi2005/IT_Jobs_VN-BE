/**
 * Test hành vi sanitize chống XSS. Chạy: node test/xss.sanitize.test.js
 * Không dùng framework ngoài để không thêm devDependency vào dự án.
 */
import assert from "node:assert";
import fs from "node:fs";
import {
  sanitizePlainText,
  sanitizeRichText,
  escapeHtml,
  removeDangerousMarkup,
} from "../helper/sanitize.helper.js";

const log = (text) => console.log(text);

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

const PAYLOADS = [
  `<script>alert(1)</script>`,
  `<img src=x onerror=alert(1)>`,
  `<IMG SRC="javascript:alert('XSS')">`,
  `<svg/onload=alert(1)>`,
  `<iframe src="javascript:alert(1)"></iframe>`,
  `<body onload=alert(1)>`,
  `<a href="javascript:alert(1)">click</a>`,
  `<a href="jAvA\tsCrIpT:alert(1)">click</a>`,
  `<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>`,
  `"><script>alert(1)</script>`,
  `'><script>alert(1)</script>`,
  `<scr<script>ipt>alert(1)</scr</script>ipt>`,
  `<!--<script>alert(1)</script>-->`,
  `<details open ontoggle=alert(1)>`,
  `<div style="background:url(javascript:alert(1))">x</div>`,
  `<<script>script>alert(1)<</script>/script>`,
];

// Regex bắt mọi dấu hiệu thực thi được mã trong output
const DANGEROUS = /<script|javascript:|onerror\s*=|onload\s*=|ontoggle\s*=|onclick\s*=|data:text\/html|<iframe|<object|<embed|<svg|<math|<template/i;

log("\n[1] sanitizePlainText — phải xoá sạch khả năng thực thi");
for (const payload of PAYLOADS) {
  test(`plain: ${payload.slice(0, 45)}`, () => {
    const output = sanitizePlainText(payload, 2000);
    assert.ok(!DANGEROUS.test(output), `còn mã nguy hiểm: ${output}`);
    assert.ok(!/<[a-z]/i.test(output), `còn thẻ HTML: ${output}`);
  });
}

log("\n[2] sanitizeRichText — giữ định dạng, bỏ mã");
for (const payload of PAYLOADS) {
  test(`rich: ${payload.slice(0, 45)}`, () => {
    const output = sanitizeRichText(payload, 20000);
    assert.ok(!DANGEROUS.test(output), `còn mã nguy hiểm: ${output}`);
  });
}

log("\n[3] sanitizeRichText — không phá nội dung hợp lệ");
test("giữ <p>, <b>, <ul>, <li>, <br>", () => {
  const input = "<p>Mô tả <b>công việc</b></p><ul><li>React</li><li>Node</li></ul><br>";
  const output = sanitizeRichText(input);
  for (const tag of ["<p>", "</p>", "<b>", "</b>", "<ul>", "<li>", "<br>"]) {
    assert.ok(output.includes(tag), `mất thẻ hợp lệ ${tag}: ${output}`);
  }
});
test("link https giữ lại kèm rel an toàn", () => {
  const output = sanitizeRichText('<a href="https://itjobs.vn">x</a>');
  assert.ok(output.includes('href="https://itjobs.vn"'), output);
  assert.ok(output.includes('rel="noopener noreferrer nofollow"'), output);
});
test("link javascript: bị bỏ href", () => {
  const output = sanitizeRichText('<a href="javascript:alert(1)">x</a>');
  assert.ok(!output.includes("javascript:"), output);
  assert.ok(!output.includes("href"), output);
});
test("thuộc tính on* bị bỏ", () => {
  const output = sanitizeRichText('<p onmouseover="alert(1)">x</p>');
  assert.ok(!/on\w+=/i.test(output), output);
  assert.ok(output.includes("<p>"), output);
});
test("href dị dạng java\\tscript: bị chặn", () => {
  const output = sanitizeRichText('<a href="java\tscript:alert(1)">x</a>');
  assert.ok(!/java\s*script:/i.test(output), output);
});

log("\n[4] escapeHtml — nhúng vào email phải vô hại");
test("escape thẻ trong tên", () => {
  const output = escapeHtml('<img src=x onerror=alert(1)>');
  assert.ok(!output.includes("<"), output);
  assert.ok(output.includes("&lt;img"), output);
});
test("escape dấu nháy để không thoát khỏi attribute", () => {
  const output = escapeHtml(`" onmouseover="alert(1)`);
  assert.ok(!output.includes('"'), output);
});

log("\n[5] removeDangerousMarkup — lớp chặn ở middleware");
for (const payload of PAYLOADS) {
  test(`mw: ${payload.slice(0, 45)}`, () => {
    const output = removeDangerousMarkup(payload);
    assert.ok(
      !/<script|javascript:|on\w+\s*=|data:text\/html|<iframe|<svg|<math|<template/i.test(
        output
      ),
      `còn mã: ${output}`
    );
  });
}
test("giữ nguyên tiếng Việt có dấu", () => {
  const input = "Lập trình viên Backend tại Hà Nội";
  assert.strictEqual(removeDangerousMarkup(input), input);
});
test("giữ nguyên chữ có dấu <, > dạng thực thể", () => {
  const input = "Lương > 1000$ & thưởng";
  assert.strictEqual(removeDangerousMarkup(input), input);
});
test("chặn ký tự null", () => {
  assert.strictEqual(removeDangerousMarkup("a\u0000b"), "ab");
});
test("không treo với payload lớn (ReDoS)", () => {
  const big = "<".repeat(20000) + "script" + ">".repeat(20000);
  const start = Date.now();
  removeDangerousMarkup(big);
  sanitizeRichText(big);
  sanitizePlainText(big);
  const cost = Date.now() - start;
  assert.ok(cost < 2000, `quá chậm: ${cost}ms`);
});

log(`\n${passed} test PASS\n`);

