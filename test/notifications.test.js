import assert from "node:assert/strict";
import { test } from "node:test";
import {
  escapeHtml,
  renderEmailLayout,
  buildTopupSuccessEmail,
  buildJobExpiringEmail,
  buildBoostExpiringEmail,
  buildLowBalanceEmail,
  buildNewCvEmail,
  buildInvitationResponseEmail,
} from "../service/email.service.js";
import { LOW_BALANCE_THRESHOLD } from "../config/credits.js";

test("escapeHtml chặn chèn thẻ HTML từ dữ liệu người dùng", () => {
  assert.equal(
    escapeHtml(`<script>alert("x")</script> & 'test'`),
    "&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;test&#39;"
  );
});

test("renderEmailLayout escape toàn bộ tiêu đề, lời chào, dòng dữ liệu và CTA", () => {
  const html = renderEmailLayout({
    title: "<b>Tiêu đề</b>",
    greeting: "Chào <img src=x>",
    intro: "Nội dung <script>",
    rows: [{ label: "<i>Nhãn</i>", value: "<script>value</script>" }],
    ctaLabel: "Bấm <b>đây</b>",
    ctaUrl: "https://example.com/?a=1&b=2",
    note: "<iframe>",
  });
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<img src=x>"));
  assert.ok(!html.includes("<iframe>"));
  assert.ok(html.includes("&lt;b&gt;Tiêu đề&lt;/b&gt;"));
  assert.ok(html.includes("https://example.com/?a=1&amp;b=2"));
});

test("email biên nhận nạp credit có đủ số credit, số tiền, số dư và mã đơn", () => {
  const mail = buildTopupSuccessEmail({
    company: { companyName: "Công ty <ABC>" },
    order: {
      _id: "64b000000000000000000001",
      txnRef: "64b000000000000000000001",
      packId: "pack_199",
      packName: "Gói Chuyên Nghiệp",
      credits: 220,
      amountVnd: 199000,
      vnpTransactionNo: "14001234",
      paidAt: new Date("2026-06-01T03:00:00.000Z"),
    },
    balance: 320,
  });
  assert.match(mail.subject, /220 credit/);
  assert.ok(mail.html.includes("Công ty &lt;ABC&gt;"));
  assert.ok(mail.html.includes("199.000đ"));
  assert.ok(mail.html.includes("320 credit"));
  assert.ok(mail.html.includes("Gói Chuyên Nghiệp"));
  assert.ok(mail.html.includes("14001234"));
  assert.ok(mail.html.includes("/company-manage/wallet"));
});

test("email nhắc tin sắp hết hạn tính đúng thời gian còn lại", () => {
  const now = new Date("2026-06-01T00:00:00.000Z");
  const mail = buildJobExpiringEmail({
    company: { companyName: "ITJobs" },
    job: {
      title: "Senior <React> Developer",
      expiresAt: new Date(now.getTime() + 48 * 60 * 60 * 1000),
    },
    now,
  });
  assert.match(mail.subject, /Senior <React> Developer/);
  assert.ok(mail.html.includes("Senior &lt;React&gt; Developer"));
  assert.ok(mail.html.includes("2 ngày"));
  assert.ok(mail.html.includes("/company-manage/job/list"));
});

test("email nhắc gói đẩy TOP sắp hết hạn và cảnh báo số dư thấp", () => {
  const now = new Date("2026-06-01T00:00:00.000Z");
  const boostMail = buildBoostExpiringEmail({
    company: { companyName: "ITJobs" },
    job: {
      title: "Backend Engineer",
      boostMode: "prepaid",
      boostUntil: new Date(now.getTime() + 5 * 60 * 60 * 1000),
    },
    now,
  });
  assert.match(boostMail.subject, /Backend Engineer/);
  assert.ok(boostMail.html.includes("Trả trước"));
  assert.ok(boostMail.html.includes("5 giờ"));

  const lowMail = buildLowBalanceEmail({
    company: { companyName: "ITJobs" },
    balance: 7,
    threshold: LOW_BALANCE_THRESHOLD,
  });
  assert.match(lowMail.subject, /7 credit/);
  assert.ok(lowMail.html.includes("20 credit"));
  assert.ok(lowMail.html.includes("/company-manage/wallet"));
});

test("email CV mới và phản hồi lời mời có thông tin ứng viên, không chèn HTML", () => {
  const cvMail = buildNewCvEmail({
    company: { companyName: "ITJobs" },
    job: { title: "Frontend Engineer" },
    cv: {
      _id: "64b000000000000000000002",
      fullName: "Nguyễn <Văn> A",
      email: "a@example.com",
      phone: "0900000000",
      createdAt: new Date("2026-06-01T03:00:00.000Z"),
    },
  });
  assert.match(cvMail.subject, /Frontend Engineer/);
  assert.ok(cvMail.html.includes("Nguyễn &lt;Văn&gt; A"));
  assert.ok(cvMail.html.includes("a@example.com"));
  assert.ok(cvMail.html.includes("/company-manage/cv/detail/64b000000000000000000002"));

  const accepted = buildInvitationResponseEmail({
    company: { companyName: "ITJobs" },
    job: { title: "Frontend Engineer" },
    candidateName: "Nguyễn Văn A",
    status: "accepted",
  });
  assert.match(accepted.subject, /chấp nhận/);
  assert.ok(accepted.html.includes("Chấp nhận lời mời"));

  const declined = buildInvitationResponseEmail({
    company: { companyName: "ITJobs" },
    job: { title: "Frontend Engineer" },
    candidateName: "Nguyễn Văn A",
    status: "declined",
  });
  assert.match(declined.subject, /từ chối/);
  assert.ok(declined.html.includes("Từ chối lời mời"));
  assert.ok(declined.html.includes("/company-manage/invitations"));
});
