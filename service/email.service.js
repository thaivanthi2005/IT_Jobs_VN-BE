import AccountCompany from "../model/account-company.model.js";
import Job from "../model/job.model.js";
import { sendMail } from "../helper/mail.helper.js";

/**
 * Email thông báo cho nhà tuyển dụng.
 *
 * Nguyên tắc:
 *  - Không bao giờ throw ra ngoài luồng nghiệp vụ (nạp credit, gửi CV, phản hồi
 *    lời mời...). Nếu thiếu cấu hình SMTP hoặc gửi lỗi thì chỉ bỏ qua.
 *  - Mọi dữ liệu người dùng (tên công ty, tiêu đề tin, tên ứng viên...) đều
 *    được escape trước khi đưa vào HTML để tránh chèn thẻ.
 *  - Hàm build* là hàm thuần, dễ test; hàm queue* gửi bất đồng bộ.
 */

const getFrontendUrl = () =>
  `${process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:3000"}`.replace(
    /\/+$/,
    ""
  );

export const escapeHtml = (value) =>
  `${value ?? ""}`
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

export const isEmailConfigured = () =>
  Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS);

const formatVnd = (value) =>
  `${Math.round(Number(value) || 0).toLocaleString("vi-VN")}đ`;

const formatDateTime = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n) => `${n}`.padStart(2, "0");
  return (
    `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
};

const formatDate = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (n) => `${n}`.padStart(2, "0");
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`;
};

/** Khung email đơn giản, hiển thị tốt trên Gmail/Outlook. */
export const renderEmailLayout = ({
  preheader = "",
  title = "",
  greeting = "",
  intro = "",
  rows = [],
  ctaLabel = "",
  ctaUrl = "",
  note = "",
}) => {
  const safeRows = rows
    .filter((row) => row && row.value !== undefined && row.value !== null && `${row.value}` !== "")
    .map(
      (row) =>
        `<tr>` +
        `<td style="padding:8px 0;color:#64748b;font-size:13px;vertical-align:top;width:42%;">${escapeHtml(
          row.label
        )}</td>` +
        `<td style="padding:8px 0;color:#0f172a;font-size:13px;font-weight:600;vertical-align:top;">${escapeHtml(
          row.value
        )}</td>` +
        `</tr>`
    )
    .join("");

  const cta =
    ctaLabel && ctaUrl
      ? `<div style="margin:24px 0 8px;">` +
        `<a href="${escapeHtml(ctaUrl)}" style="display:inline-block;border-radius:10px;background:#2563eb;color:#ffffff;font-size:13px;font-weight:700;padding:12px 20px;text-decoration:none;">${escapeHtml(
          ctaLabel
        )}</a>` +
        `</div>`
      : "";

  const introHtml = intro
    ? `<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.65;">${escapeHtml(
        intro
      )}</p>`
    : "";

  const noteHtml = note
    ? `<p style="margin:18px 0 0;color:#64748b;font-size:12px;line-height:1.6;">${escapeHtml(
        note
      )}</p>`
    : "";

  const greetingHtml = greeting
    ? `<p style="margin:0 0 12px;color:#0f172a;font-size:14px;font-weight:700;">${escapeHtml(
        greeting
      )}</p>`
    : "";

  const rowsHtml = safeRows
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-top:1px solid #e2e8f0;border-bottom:1px solid #e2e8f0;margin:8px 0 4px;">${safeRows}</table>`
    : "";

  return `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">
  <span style="display:none!important;visibility:hidden;opacity:0;height:0;width:0;overflow:hidden;">${escapeHtml(
    preheader
  )}</span>
  <div style="max-width:560px;margin:0 auto;padding:28px 16px;">
    <div style="margin-bottom:16px;font-size:20px;font-weight:800;color:#1d4ed8;letter-spacing:-0.3px;">ITJobs</div>
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;padding:26px;">
      <h1 style="margin:0 0 18px;color:#0f172a;font-size:20px;line-height:1.35;">${escapeHtml(
        title
      )}</h1>
      ${greetingHtml}
      ${introHtml}
      ${rowsHtml}
      ${cta}
      ${noteHtml}
    </div>
    <p style="margin:16px 0 0;text-align:center;color:#94a3b8;font-size:11px;line-height:1.6;">
      Email tự động từ ITJobs — vui lòng không trả lời trực tiếp email này.
    </p>
  </div>
</body>
</html>`;
};

const shortOrderCode = (order) =>
  `${order?.txnRef || order?._id || ""}`.slice(-10).toUpperCase();

/* ------------------------------------------------------------------ */
/* Các mẫu email                                                        */
/* ------------------------------------------------------------------ */

export const buildTopupSuccessEmail = ({ company, order, balance }) => {
  const frontend = getFrontendUrl();
  const credits = Number(order?.credits) || 0;
  const subject = `[ITJobs] Biên nhận nạp ${credits} credit – đơn ${shortOrderCode(order)}`;
  const html = renderEmailLayout({
    preheader: `Đã cộng ${credits} credit vào ví công ty ${company?.companyName || ""}`,
    title: "Nạp credit thành công",
    greeting: `Xin chào ${company?.companyName || "Quý công ty"},`,
    intro:
      `Chúng tôi đã xác nhận thanh toán và cộng ${credits} credit vào ví của bạn. ` +
      `Dưới đây là biên nhận giao dịch.`,
    rows: [
      { label: "Mã đơn", value: shortOrderCode(order) },
      { label: "Gói nạp", value: order?.packName || order?.packId || "—" },
      { label: "Số tiền thanh toán", value: formatVnd(order?.amountVnd) },
      { label: "Số credit được cộng", value: `${credits} credit` },
      { label: "Số dư hiện tại", value: `${Number(balance) || 0} credit` },
      { label: "Mã giao dịch VNPay", value: order?.vnpTransactionNo || "—" },
      { label: "Thời gian thanh toán", value: formatDateTime(order?.paidAt || new Date()) },
    ],
    ctaLabel: "Xem ví credit",
    ctaUrl: `${frontend}/company-manage/wallet`,
    note: "Cần hỗ trợ? Vui lòng cung cấp mã đơn ở trên khi liên hệ bộ phận chăm sóc khách hàng.",
  });
  return { subject, html };
};

export const buildJobExpiringEmail = ({ company, job, now = new Date() }) => {
  const frontend = getFrontendUrl();
  const title = job?.title || "Tin tuyển dụng";
  const expiresAt = job?.expiresAt;
  const remainingMs = expiresAt ? new Date(expiresAt).getTime() - new Date(now).getTime() : 0;
  const remainingHours = Math.max(0, Math.ceil(remainingMs / (60 * 60 * 1000)));
  const remainingText =
    remainingHours >= 24
      ? `${Math.ceil(remainingHours / 24)} ngày`
      : `${remainingHours} giờ`;
  const subject = `[ITJobs] Tin "${title}" sắp hết hạn`;
  const html = renderEmailLayout({
    preheader: `Tin "${title}" sẽ hết hạn sau khoảng ${remainingText}.`,
    title: "Tin tuyển dụng sắp hết hạn",
    greeting: `Xin chào ${company?.companyName || "Quý công ty"},`,
    intro:
      `Tin tuyển dụng "${title}" của bạn sắp hết hạn đăng (còn khoảng ${remainingText}). ` +
      `Hết hạn, tin sẽ tự động ẩn khỏi trang công khai và không được hoàn credit đăng tin.`,
    rows: [
      { label: "Tin tuyển dụng", value: title },
      { label: "Ngày hết hạn", value: formatDate(expiresAt) },
      { label: "Thời gian còn lại", value: `Khoảng ${remainingText}` },
    ],
    ctaLabel: "Quản lý tin tuyển dụng",
    ctaUrl: `${frontend}/company-manage/job/list`,
    note: "Bạn có thể đăng tin mới để tiếp tục tuyển dụng sau khi tin này hết hạn.",
  });
  return { subject, html };
};

export const buildBoostExpiringEmail = ({ company, job, now = new Date() }) => {
  const frontend = getFrontendUrl();
  const title = job?.title || "Tin tuyển dụng";
  const boostUntil = job?.boostUntil;
  const remainingMs = boostUntil
    ? new Date(boostUntil).getTime() - new Date(now).getTime()
    : 0;
  const remainingHours = Math.max(1, Math.ceil(remainingMs / (60 * 60 * 1000)));
  const subject = `[ITJobs] Gói đẩy TOP tin "${title}" sắp hết hạn`;
  const html = renderEmailLayout({
    preheader: `Gói đẩy TOP tin "${title}" còn khoảng ${remainingHours} giờ.`,
    title: "Gói đẩy TOP sắp hết hạn",
    greeting: `Xin chào ${company?.companyName || "Quý công ty"},`,
    intro:
      `Gói đẩy tin "${title}" lên TOP của bạn sắp hết hạn (còn khoảng ${remainingHours} giờ). ` +
      `Sau khi hết hạn, tin sẽ trở về thứ tự thông thường và không được hoàn credit cho phần thời gian còn lại.`,
    rows: [
      { label: "Tin tuyển dụng", value: title },
      { label: "Gói đẩy TOP", value: job?.boostMode === "daily" ? "Theo ngày" : "Trả trước" },
      { label: "Thời điểm hết hạn", value: formatDateTime(boostUntil) },
    ],
    ctaLabel: "Quản lý đẩy TOP",
    ctaUrl: `${frontend}/company-manage/job/list`,
    note: "Bạn có thể đẩy TOP lại sau khi gói hiện tại kết thúc.",
  });
  return { subject, html };
};

export const buildLowBalanceEmail = ({ company, balance, threshold }) => {
  const frontend = getFrontendUrl();
  const subject = `[ITJobs] Số dư credit thấp (${balance} credit)`;
  const html = renderEmailLayout({
    preheader: `Ví credit của bạn chỉ còn ${balance} credit.`,
    title: "Số dư credit của bạn đang thấp",
    greeting: `Xin chào ${company?.companyName || "Quý công ty"},`,
    intro:
      `Ví credit của bạn hiện còn ${balance} credit (ngưỡng cảnh báo ${threshold} credit). ` +
      `Nạp thêm credit để không bị gián đoạn đăng tin và đẩy tin lên TOP.`,
    rows: [
      { label: "Số dư hiện tại", value: `${balance} credit` },
      { label: "Ngưỡng cảnh báo", value: `${threshold} credit` },
    ],
    ctaLabel: "Nạp thêm credit",
    ctaUrl: `${frontend}/company-manage/wallet`,
    note: "1 credit = 1.000đ. Ứng viên hoàn toàn miễn phí trên ITJobs.",
  });
  return { subject, html };
};

export const buildNewCvEmail = ({ company, job, cv }) => {
  const frontend = getFrontendUrl();
  const jobTitle = job?.title || "tin tuyển dụng";
  const candidateName = cv?.fullName || "Ứng viên";
  const subject = `[ITJobs] Có CV mới cho tin "${jobTitle}"`;
  const html = renderEmailLayout({
    preheader: `${candidateName} vừa ứng tuyển vào "${jobTitle}".`,
    title: "Bạn vừa nhận được CV mới",
    greeting: `Xin chào ${company?.companyName || "Quý công ty"},`,
    intro: `${candidateName} vừa gửi CV ứng tuyển vào tin "${jobTitle}". Xem hồ sơ sớm để không bỏ lỡ ứng viên phù hợp.`,
    rows: [
      { label: "Ứng viên", value: candidateName },
      { label: "Email", value: cv?.email || "—" },
      { label: "Điện thoại", value: cv?.phone || "—" },
      { label: "Vị trí ứng tuyển", value: jobTitle },
      { label: "Thời gian gửi", value: formatDateTime(cv?.createdAt || new Date()) },
    ],
    ctaLabel: "Xem CV ứng viên",
    ctaUrl: `${frontend}/company-manage/cv/detail/${cv?._id || ""}`,
    note: "Thông tin CV chỉ hiển thị cho nhà tuyển dụng sở hữu tin tuyển dụng này.",
  });
  return { subject, html };
};

export const buildInvitationResponseEmail = ({ company, job, candidateName, status, respondedAt }) => {
  const frontend = getFrontendUrl();
  const accepted = status === "accepted";
  const jobTitle = job?.title || "tin tuyển dụng";
  const name = candidateName || "Ứng viên";
  const statusLabel = accepted ? "Chấp nhận lời mời" : "Từ chối lời mời";
  const subject = `[ITJobs] ${name} đã ${accepted ? "chấp nhận" : "từ chối"} lời mời cho tin "${jobTitle}"`;
  const html = renderEmailLayout({
    preheader: `${name} đã ${accepted ? "chấp nhận" : "từ chối"} lời mời ứng tuyển của bạn.`,
    title: "Ứng viên đã phản hồi lời mời",
    greeting: `Xin chào ${company?.companyName || "Quý công ty"},`,
    intro: accepted
      ? `${name} đã chấp nhận lời mời ứng tuyển vào tin "${jobTitle}". Ứng viên có thể sẽ gửi CV cho bạn ở bước tiếp theo.`
      : `${name} đã từ chối lời mời ứng tuyển vào tin "${jobTitle}". Bạn có thể tiếp tục tìm ứng viên phù hợp khác.`,
    rows: [
      { label: "Ứng viên", value: name },
      { label: "Tin tuyển dụng", value: jobTitle },
      { label: "Phản hồi", value: statusLabel },
      { label: "Thời gian phản hồi", value: formatDateTime(respondedAt || new Date()) },
    ],
    ctaLabel: "Xem lời mời đã gửi",
    ctaUrl: `${frontend}/company-manage/invitations`,
    note: "Chấp nhận lời mời không tự động tạo CV; ứng viên cần ứng tuyển trực tiếp nếu muốn gửi CV.",
  });
  return { subject, html };
};

/* ------------------------------------------------------------------ */
/* Gửi email                                                            */
/* ------------------------------------------------------------------ */

const findCompany = async (companyId) => {
  if (!companyId) return null;
  try {
    return await AccountCompany.findById(companyId, { companyName: 1, email: 1 }).lean();
  } catch {
    return null;
  }
};

/**
 * Gửi email cho công ty. Trả về true/false; không bao giờ throw.
 * Nếu công ty không có email hoặc chưa cấu hình SMTP thì bỏ qua an toàn.
 */
export const sendCompanyEmail = async ({ companyId, company, subject, html }) => {
  try {
    if (!isEmailConfigured()) return false;
    const target = company || (await findCompany(companyId));
    const to = `${target?.email || ""}`.trim();
    if (!to) return false;
    return await sendMail(to, subject, html);
  } catch (error) {
    console.error("[email-notify] Không gửi được email:", error.message);
    return false;
  }
};

/** Gửi bất đồng bộ để không làm chậm request nghiệp vụ. */
export const queueCompanyEmail = (payload) => {
  void sendCompanyEmail(payload).catch((error) =>
    console.error("[email-notify] Lỗi hàng đợi:", error.message)
  );
};

/* ------------------------------------------------------------------ */
/* Điểm gọi tiện dụng                                                   */
/* ------------------------------------------------------------------ */

/** Gửi email biên nhận nạp credit; trả về true nếu đã gửi thành công. */
export const sendTopupReceiptEmail = async ({ order, balance }) => {
  try {
    if (!order) return false;
    const company = await findCompany(order.companyId);
    if (!company) return false;
    const mail = buildTopupSuccessEmail({ company, order, balance });
    return await sendCompanyEmail({ company, ...mail });
  } catch (error) {
    console.error("[email-notify] topup:", error.message);
    return false;
  }
};

export const queueTopupReceiptEmail = async ({ order, balance }) => {
  await sendTopupReceiptEmail({ order, balance });
};

export const queueJobExpiringEmail = async ({ job, now = new Date() }) => {
  try {
    const company = await findCompany(job?.companyId);
    if (!company) return;
    queueCompanyEmail({ company, ...buildJobExpiringEmail({ company, job, now }) });
  } catch (error) {
    console.error("[email-notify] job-expiring:", error.message);
  }
};

export const queueBoostExpiringEmail = async ({ job, now = new Date() }) => {
  try {
    const company = await findCompany(job?.companyId);
    if (!company) return;
    queueCompanyEmail({ company, ...buildBoostExpiringEmail({ company, job, now }) });
  } catch (error) {
    console.error("[email-notify] boost-expiring:", error.message);
  }
};

export const queueLowBalanceEmail = async ({ companyId, balance, threshold }) => {
  try {
    const company = await findCompany(companyId);
    if (!company) return;
    queueCompanyEmail({ company, ...buildLowBalanceEmail({ company, balance, threshold }) });
  } catch (error) {
    console.error("[email-notify] low-balance:", error.message);
  }
};

export const queueNewCvEmail = async ({ companyId, jobId, cv }) => {
  try {
    const company = await findCompany(companyId);
    if (!company) return;
    const job =
      jobId && Job.db?.readyState === 1
        ? await Job.findById(jobId, { title: 1, companyId: 1 }).lean().catch(() => null)
        : null;
    queueCompanyEmail({ company, ...buildNewCvEmail({ company, job, cv }) });
  } catch (error) {
    console.error("[email-notify] new-cv:", error.message);
  }
};

export const queueInvitationResponseEmail = async ({
  companyId,
  jobId,
  candidateName,
  status,
  respondedAt,
}) => {
  try {
    const company = await findCompany(companyId);
    if (!company) return;
    const job =
      jobId && Job.db?.readyState === 1
        ? await Job.findById(jobId, { title: 1, companyId: 1 }).lean().catch(() => null)
        : null;
    queueCompanyEmail({
      company,
      ...buildInvitationResponseEmail({
        company,
        job,
        candidateName,
        status,
        respondedAt,
      }),
    });
  } catch (error) {
    console.error("[email-notify] invitation-response:", error.message);
  }
};
