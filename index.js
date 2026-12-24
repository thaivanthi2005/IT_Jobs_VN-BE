import express from "express";
import cors from "cors";
import helmet from "helmet";
import router from "./router/index.route.js";
import dotenv from "dotenv";
import { connectDB } from "./config/database.js";
import cookieParser from "cookie-parser";
import * as rateLimitMiddleware from "./middleware/rateLimit.middleware.js";
import * as sanitizeMiddleware from "./middleware/sanitize.middleware.js";
import { createCsrfProtection } from "./middleware/csrf.middleware.js";
import { isAllowedOrigin } from "./config/security.js";
import { startBoostScheduler } from "./service/boostScheduler.service.js";
import { startMaintenanceScheduler } from "./service/maintenanceScheduler.service.js";

// Load biến môi trường
dotenv.config();

const app = express();
const port = process.env.PORT || 4000;

// Khi chạy sau reverse proxy (Render, Railway, Nginx, ...), cần bật để
// Express đọc đúng IP thật của client trong header X-Forwarded-For.
// Không bật thì express-rate-limit sẽ thấy mọi request cùng 1 IP và chặn nhầm.
if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

// Không cho lộ thông tin server ra ngoài header
app.disable("x-powered-by");

// Kiểm tra biến môi trường bắt buộc, tránh chạy với secret rỗng
if (!process.env.JWT_SECRET) {
  console.error("Thiếu biến môi trường JWT_SECRET trong file .env !");
  process.exit(1);
}

// Kết nối cơ sở dữ liệu MongoDB Atlas, sau đó bật cron trừ credit đẩy tin theo ngày
connectDB().then((connected) => {
  if (connected) {
    startBoostScheduler();
    startMaintenanceScheduler();
  }
});

/* Thiết lập các HTTP header bảo mật.
   CSP tường minh thay vì mặc định của helmet: API này chỉ trả JSON nên không
   cần tải script/style từ đâu cả. Nếu một payload XSS lọt qua lớp sanitize,
   `default-src 'none'` chặn luôn việc nạp mã từ nguồn ngoài. Nếu sau này có
   route trả HTML (ví dụ trang xác nhận), cần nới `default-src` cho đúng nguồn
   thay vì bỏ CSP. */
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        scriptSrc: ["'none'"], // Không có inline script => chặn XSS reflected
        styleSrc: ["'none'"],
        imgSrc: ["'self'", "data:", "https:"], // Ảnh Cloudinary
        connectSrc: ["'self'"],
        fontSrc: ["'none'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"], // Chống clickjacking
        baseUri: ["'none'"],
        formAction: ["'none'"],
        // Chỉ nạp qua HTTPS trong 1 năm (kể cả subdomain)
        upgradeInsecureRequests: [],
      },
    },
    // HSTS: bắt trình duyệt luôn dùng HTTPS, chống SSL-strip
    strictTransportSecurity: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
    referrerPolicy: { policy: "no-referrer" },
    // X-Frame-Options đồng bộ với CSP frame-ancestors (chống clickjacking)
    xFrameOptions: { action: "deny" },
    // Header cũ của IE, đã lỗi thời và có thể gây hại => tắt hẳn
    xXssProtection: false,
  })
);

// Helmet chạy trước CORS để response bị từ chối cũng có security headers.
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || isAllowedOrigin(origin)) return callback(null, true);
    return callback(new Error("Origin không được phép truy cập!"));
  },
  methods: ["GET", "PUT", "POST", "DELETE", "PATCH"],
  allowedHeaders: ["Content-Type", "Authorization", "X-CSRF-Token"],
  credentials: true,
}));

// Giới hạn dung lượng body để tránh payload quá lớn
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(cookieParser());

// Chặn NoSQL Injection + XSS trên body, query và params
app.use(sanitizeMiddleware.sanitizeRequest);

// Giới hạn số request để chống spam
app.use(rateLimitMiddleware.apiLimiter);

// Kiểm CSRF trước router và multer: request sai không được ghi DB hay upload file.
const csrf = createCsrfProtection();
app.get("/auth/csrf", csrf.csrfToken);
app.use(csrf.protect);

// Định tuyến API
app.use("/", router);

// Route không tồn tại
app.use((req, res) => {
  res.status(404).json({
    code: "error",
    message: "Đường dẫn không tồn tại!",
  });
});

// Middleware xử lý lỗi tập trung (không trả stack trace ra ngoài)
app.use((err, req, res, next) => {
  if (err.code === "EBADCSRFTOKEN") {
    return res.status(403).json({
      code: "error",
      errorCode: "CSRF_INVALID",
      message: "Phiên xác thực yêu cầu không hợp lệ. Vui lòng thử lại!",
    });
  }
  console.error(err);

  // Lỗi upload file (multer)
  if (err.code === "LIMIT_FILE_SIZE") {
    res.status(400).json({
      code: "error",
      message: "File tải lên vượt quá dung lượng cho phép!",
    });
    return;
  }

  if (err.code === "LIMIT_FILE_COUNT") {
    res.status(400).json({
      code: "error",
      message: "Số lượng file tải lên vượt quá cho phép!",
    });
    return;
  }

  if (err.code === "LIMIT_FIELD_COUNT" || err.code === "LIMIT_FIELD_VALUE") {
    res.status(400).json({
      code: "error",
      message: "Dữ liệu gửi lên vượt quá giới hạn cho phép!",
    });
    return;
  }

  // Định dạng file không hợp lệ (fileFilter)
  if (err.message === "Định dạng file không được phép!") {
    res.status(400).json({
      code: "error",
      message: err.message,
    });
    return;
  }

  // Body gửi lên quá lớn
  if (err.type === "entity.too.large") {
    res.status(413).json({
      code: "error",
      message: "Dữ liệu gửi lên quá lớn!",
    });
    return;
  }

  // JSON không đúng định dạng
  if (err.type === "entity.parse.failed") {
    res.status(400).json({
      code: "error",
      message: "Dữ liệu gửi lên không đúng định dạng JSON!",
    });
    return;
  }

  // CORS chặn domain lạ
  if (err.message === "Origin không được phép truy cập!") {
    res.status(403).json({
      code: "error",
      message: err.message,
    });
    return;
  }

  res.status(500).json({
    code: "error",
    message: "Có lỗi xảy ra, vui lòng thử lại sau!",
  });
});

app.listen(port, () => {
  console.log(`Website ITJobs Backend (Express.js) đang chạy trên cổng ${port}`);
});
