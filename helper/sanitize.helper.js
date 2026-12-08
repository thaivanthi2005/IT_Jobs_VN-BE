/**
 * Làm sạch dữ liệu chống XSS (OWASP — mục #2: XSS).
 *
 * Nguyên tắc cốt lõi: server KHÔNG được lưu markup có thể thực thi. Cookie đã
 * `httpOnly` nên kẻ tấn công không đọc được token, nhưng Stored XSS vẫn đánh
 * cắp được phiên qua kênh khác (gửi request thay người dùng, đổi mật khẩu, đọc
 * dữ liệu hiển thị trên trang). Vì vậy dữ liệu vào DB phải bị loại bỏ:
 *  - thẻ có thể chạy mã: script, iframe, object, embed, svg, math, template...
 *  - thuộc tính sự kiện: onerror, onload, onclick...
 *  - URL nguy hiểm: javascript:, data:, vbscript:
 *
 * Ba hàm, dùng đúng chỗ:
 *  - `sanitizePlainText` : bỏ TOÀN BỘ thẻ. Dùng cho họ tên, tên công ty, chức
 *    vụ, địa chỉ, số điện thoại, tiêu đề, công nghệ... (field không cần định dạng).
 *  - `sanitizeRichText`  : giữ thẻ định dạng an toàn (p, br, b, i, ul, li, a...).
 *    Dùng cho field mô tả dài mà Frontend hiển thị dạng HTML.
 *  - `escapeHtml`        : escape khi nhúng dữ liệu người dùng vào HTML do
 *    server tự sinh (email OTP). Email không phải React nên không có cơ chế
 *    "escape output" tự động — phải escape thủ công.
 *
 * Lưu ý: đây là lớp phòng thủ phía server. Frontend vẫn nên escape khi render
 * (React tự escape) và hạn chế `dangerouslySetInnerHTML`; CSP ở `index.js` là
 * lớp chặn cuối nếu một payload nào đó lọt qua.
 */

// Chặn payload khổng lồ làm nghẽn regex trước khi kịp validate bằng Joi
const MAX_INPUT_LENGTH = 50000;

// Thẻ được giữ lại trong nội dung "giàu định dạng" (mô tả công việc / công ty)
const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "hr",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "code",
  "a",
]);

// Thẻ tự đóng, không có nội dung
const VOID_TAGS = new Set(["br", "hr"]);

// Thẻ vừa bị xoá cả khối (kèm nội dung) vừa bị xoá thẻ đơn lẻ
const DANGEROUS_TAGS =
  "script|style|iframe|frame|frameset|object|embed|applet|svg|math|template|noscript|textarea|select|form|input|button|link|meta|base|xml";

/* Tag pattern: mỗi alternative loại trừ nhau (chuỗi trong nháy kép, chuỗi trong
   nháy đơn, ký tự thường) nên regex chạy tuyến tính, không bị ReDoS. */
const TAG_PATTERN = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;

const escapeText = (text) =>
  `${text}`.replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeAttr = (text) =>
  `${text}`
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** Xoá thẻ nguy hiểm kèm toàn bộ nội dung bên trong (nội dung <script> là mã). */
const stripDangerousBlocks = (html) =>
  `${html}`
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      new RegExp(`<(${DANGEROUS_TAGS})\\b[\\s\\S]*?<\\/\\1\\s*>`, "gi"),
      ""
    )
    .replace(new RegExp(`<\\/?(${DANGEROUS_TAGS})\\b[^>]*>`, "gi"), "");

/**
 * Vô hiệu hoá scheme thực thi được ở BẤT KỲ vị trí nào trong chuỗi, không chỉ
 * trong thuộc tính `href`/`src`. Cần thiết vì chúng còn xuất hiện trong CSS
 * (`style="background:url(javascript:...)"`) hoặc dưới dạng chữ thô, nơi các
 * rule theo thuộc tính không bắt được.
 * Khoảng trắng bị chèn giữa tên scheme (`java\tscript:`) được so khớp bằng `\s*`.
 */
const stripExecutableScheme = (value) =>
  `${value}`
    .replace(/(?:javascript|vbscript)\s*:/gi, "")
    .replace(/data\s*:\s*text\/html/gi, "data:blocked/")
    .replace(/data\s*:\s*application\/xhtml/gi, "data:blocked/");

/** Đọc một thuộc tính trong chuỗi thuộc tính thô của thẻ. */
const getAttr = (rawAttrs, wanted) => {
  const pattern = new RegExp(
    `(?:^|\\s)${wanted}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'\`=<>]+))`,
    "i"
  );
  const found = pattern.exec(`${rawAttrs ?? ""}`);
  if (!found) return "";
  return found[1] ?? found[2] ?? found[3] ?? "";
};

/**
 * Allowlist scheme cho href. Chỉ chấp nhận http(s), mailto, tel và URL tương
 * đối. `javascript:`, `data:`, `vbscript:` và protocol-relative (`//evil.com`)
 * bị từ chối. Khoảng trắng/control bị xoá trước khi so sánh vì `java\tscript:`
 * vẫn được một số trình duyệt hiểu là scheme.
 */
const isSafeHref = (href) => {
  const value = `${href}`.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
  if (!value) return false;
  if (value.startsWith("//")) return false;
  if (value.startsWith("http://") || value.startsWith("https://")) return true;
  if (value.startsWith("mailto:") || value.startsWith("tel:")) return true;
  // Không có scheme => URL tương đối (/jobs, #top, images/a.png)
  return !/^[a-z][a-z0-9+.-]*:/.test(value);
};

/** Dựng lại một thẻ đã qua allowlist (bỏ mọi thuộc tính không được phép). */
const renderTag = (isClosing, rawName, rawAttrs) => {
  const name = `${rawName}`.toLowerCase();

  if (!ALLOWED_TAGS.has(name)) return "";
  if (isClosing) return `</${name}>`;
  if (VOID_TAGS.has(name)) return `<${name}>`;
  if (name !== "a") return `<${name}>`;

  const href = getAttr(rawAttrs, "href");
  if (!href || !isSafeHref(href)) return "";
  /* rel="noopener noreferrer" chặn tabnabbing (trang đích đổi location của
     tab gốc), "nofollow" giảm giá trị SEO của link do người dùng chèn. */
  return `<a href="${escapeAttr(
    href
  )}" target="_blank" rel="noopener noreferrer nofollow">`;
};

/**
 * Làm sạch nội dung HTML do người dùng nhập: giữ thẻ định dạng, bỏ mọi thứ có
 * thể thực thi. Phần text nằm ngoài thẻ được escape `<` `>` để một thẻ dị dạng
 * (thiếu `>`) không thể "mở" ra thành thẻ thật khi trình duyệt ghép chuỗi.
 */
export const sanitizeRichText = (value, maxLength = 20000) => {
  if (value === null || value === undefined) return "";

  const html = stripDangerousBlocks(`${value}`.slice(0, MAX_INPUT_LENGTH));

  let output = "";
  let cursor = 0;

  for (const match of html.matchAll(TAG_PATTERN)) {
    output += escapeText(html.slice(cursor, match.index));
    output += renderTag(match[1] === "/", match[2], match[3]);
    cursor = match.index + match[0].length;
  }

  output += escapeText(html.slice(cursor));

  /* Thẻ lạ bị bỏ nhưng phần text bên trong vẫn còn, nên scheme thực thi có thể
     sống sót dưới dạng chữ (ví dụ `style="background:url(javascript:...)"` khi
     thẻ div bị loại). Dọn thêm một lượt trên toàn chuỗi kết quả. */
  return stripExecutableScheme(output).slice(0, maxLength);
};

/**
 * Làm sạch chuỗi thuần: bỏ hết thẻ, gộp khoảng trắng, cắt độ dài.
 * Dùng cho field mà Frontend chỉ hiển thị dạng text (họ tên, tên công ty...).
 */
export const sanitizePlainText = (value, maxLength = 200) => {
  if (value === null || value === undefined) return "";

  const text = `${value}`
    .slice(0, MAX_INPUT_LENGTH)
    // Bỏ comment HTML: `<!--` có thể che phần còn lại của trang
    .replace(/<!--[\s\S]*?-->/g, "")
    // Bỏ mọi cặp <...>
    .replace(/<[^>]*>/g, " ")
    // Thẻ dị dạng không có ">" đóng: chỉ còn dấu ngoặc, bỏ luôn
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return text.slice(0, maxLength);
};

/**
 * Escape để nhúng an toàn vào HTML server tự sinh (email OTP, email đổi mật
 * khẩu). Tên công ty / họ tên do người dùng nhập, nhúng thẳng vào template là
 * chèn được thẻ vào mail của chính họ hoặc của người khác.
 */
export const escapeHtml = (value) =>
  `${value ?? ""}`
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/**
 * Lớp chặn sớm cho MỌI chuỗi đi vào server (body + query): xoá ký tự null,
 * comment HTML, khối thẻ nguy hiểm, thuộc tính sự kiện `on*=` và URL
 * `javascript:`/`data:`. Không làm mất định dạng của field mô tả (khác với
 * `sanitizePlainText`), nên gọi được ở tầng middleware trước khi biết field
 * nào là rich text.
 */
/**
 * Lớp chặn sớm cho MỌI chuỗi đi vào server (body + query): xoá ký tự null,
 * comment HTML, khối thẻ nguy hiểm, thuộc tính sự kiện `on*=` và URL
 * `javascript:`/`data:`. Không làm mất định dạng của field mô tả (khác với
 * `sanitizePlainText`), nên gọi được ở tầng middleware trước khi biết field
 * nào là rich text.
 */
export const removeDangerousMarkup = (value) => {
  if (typeof value !== "string" || !value) return value;

  const cleaned = value
    .slice(0, MAX_INPUT_LENGTH)
    .replace(/\u0000/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      new RegExp(`<(${DANGEROUS_TAGS})\\b[\\s\\S]*?<\\/\\1\\s*>`, "gi"),
      ""
    )
    .replace(new RegExp(`<\\/?(${DANGEROUS_TAGS})\\b[^>]*>`, "gi"), "")
    // onerror=... onload=... onclick=... (có hoặc không có nháy)
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    // href="javascript:..." src='data:...' xlink:href=vbscript:...
    .replace(
      /\s(href|src|xlink:href|action|formaction)\s*=\s*["']?\s*(?:javascript|data|vbscript)\s*:[^"'\s>]*/gi,
      ""
    );

  return stripExecutableScheme(cleaned);
};
