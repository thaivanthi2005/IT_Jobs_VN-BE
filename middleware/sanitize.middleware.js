import { removeDangerousMarkup } from "../helper/sanitize.helper.js";

/**
 * Làm sạch đầu vào ở hai lớp:
 *  1. Chống NoSQL Injection: bỏ key bắt đầu bằng `$` hoặc chứa `.` (toán tử Mongo).
 *  2. Chống XSS: mọi chuỗi đi vào server bị xoá thẻ nguy hiểm, thuộc tính sự
 *     kiện `on*`, URL `javascript:`/`data:`. Frontend là nơi render nên tưởng
 *     như chỉ cần escape ở đó, nhưng dữ liệu bẩn đã nằm trong DB thì mọi client
 *     (web, mobile, email) đều dính — phải chặn từ cửa vào.
 *
 * Làm sạch CẢ body, query và params: trước đây chỉ có body, nên
 * `?keyword=<img src=x onerror=alert(1)>` vẫn đi thẳng vào DB/response.
 *
 * Các field KHÔNG được chạy qua bộ lọc XSS (xem `RAW_STRING_FIELDS` bên dưới).
 */
/**
 * Các field KHÔNG được chạy qua bộ lọc XSS.
 *
 * Lý do: bộ lọc `removeDangerousMarkup` xoá chuỗi `javascript:`, `vbscript:`,
 * `data:text/html` ở bất kỳ đâu trong chuỗi. Mật khẩu là dữ liệu đối chiếu
 * bcrypt — sửa một ký tự là hash không khớp, tài khoản đúng mật khẩu vẫn bị
 * báo "sai mật khẩu". Ví dụ thật: `Myjavascript:pass1` bị cắt thành `Mypass1`.
 *
 * Các field này vẫn đi qua lớp chống NoSQL Injection (bỏ key `$`/`.`) và vẫn
 * được validate bằng Joi ở tầng route, nên không nới lỏng bảo mật: mật khẩu
 * chỉ được so sánh bằng bcrypt, không bao giờ render ra HTML.
 */
const RAW_STRING_FIELDS = new Set([
  "password",
  "currentPassword",
  "newPassword",
  "confirmPassword",
  "otp",
]);

const sanitizeValue = (value, fieldName = "") => {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item));
  }

  if (value && typeof value === "object" && !(value instanceof Date)) {
    const dataFinal = {};
    for (const key of Object.keys(value)) {
      // Key bắt đầu bằng "$" hoặc chứa "." là đặc trưng của toán tử MongoDB
      if (key.startsWith("$") || key.includes(".")) continue;
      dataFinal[key] = sanitizeValue(value[key], key);
    }
    return dataFinal;
  }

  if (typeof value === "string") {
    // Giữ nguyên mật khẩu/OTP: chỉ cắt ký tự null, không đụng nội dung.
    if (RAW_STRING_FIELDS.has(fieldName)) {
      return value.replace(/\u0000/g, "");
    }
    return removeDangerousMarkup(value);
  }

  return value;
};

/**
 * Express 5 định nghĩa `req.query` và `req.params` là **getter trên prototype**,
 * trả về object mới mỗi lần đọc. Vì vậy:
 *  - `req.query = {...}` ném TypeError (chỉ có getter), và
 *  - `req.query.keyword = "x"` không có tác dụng: lần đọc sau lại là object mới.
 * Cách duy nhất đúng là định nghĩa lại property trên chính instance request.
 * `configurable: true` để tầng sau vẫn đọc/ghi được bình thường.
 */
const replaceSource = (req, key, cleaned) => {
  try {
    Object.defineProperty(req, key, {
      value: cleaned,
      writable: true,
      configurable: true,
      enumerable: true,
    });
  } catch (error) {
    /* Không override được thì vẫn cố làm sạch tại chỗ; nếu object là getter
       trả về bản mới mỗi lần đọc thì đây là no-op, và `sanitizeParams` ở tầng
       route sẽ là lớp xử lý. */
    const target = req[key];
    if (target && typeof target === "object") {
      for (const name of Object.keys(target)) {
        target[name] = sanitizeValue(target[name]);
      }
    }
  }
};

export const sanitizeBody = (req, res, next) => {
  replaceSource(req, "body", sanitizeValue(req.body));
  next();
};

/**
 * Dùng cho `req.body`, `req.query` và `req.params` (chống reflected XSS +
 * NoSQL Injection qua query string). Đặt trước router để mọi controller đều
 * nhận dữ liệu sạch.
 */
export const sanitizeRequest = (req, res, next) => {
  if (req.body && typeof req.body === "object") {
    replaceSource(req, "body", sanitizeValue(req.body));
  }
  /* Chỉ đọc `req.query` một lần rồi ghi đè: getter của Express 5 parse lại
     query string ở mỗi lần đọc, nên đọc nhiều lần là làm việc thừa. */
  const query = req.query;
  if (query && typeof query === "object") {
    replaceSource(req, "query", sanitizeValue(query));
  }
  const params = req.params;
  if (params && typeof params === "object") {
    replaceSource(req, "params", sanitizeValue(params));
  }
  next();
};

/**
 * Bản dùng cho route có upload file: multer đọc multipart/form-data và ghi
 * `req.body` SAU khi middleware app-level đã chạy, nên body của các route này
 * chưa từng được làm sạch. Gắn middleware này NGAY SAU multer trong route.
 */
export const sanitizeMultipartBody = (req, res, next) => {
  if (req.body && typeof req.body === "object") {
    replaceSource(req, "body", sanitizeValue(req.body));
  }
  next();
};

/**
 * Dùng ở tầng route, sau khi Express đã parse `:params`. Middleware app-level
 * chạy trước router nên lúc đó `req.params` còn rỗng; phải gắn SAU matcher của
 * route mới làm sạch được giá trị `:id` trên URL.
 */
export const sanitizeParams = (req, res, next) => {
  if (req.params && typeof req.params === "object") {
    replaceSource(req, "params", sanitizeValue(req.params));
  }
  next();
};
