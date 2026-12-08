import mongoose from "mongoose";
import { sanitizeParams } from "./sanitize.middleware.js";

/**
 * Kiểm tra tham số :id trên URL có đúng định dạng ObjectId của MongoDB.
 *
 * `sanitizeParams` được gọi trước để chuỗi trên URL cũng đi qua lớp chống XSS:
 * middleware làm sạch ở `index.js` chạy TRƯỚC router, lúc đó `req.params` còn
 * rỗng, nên nếu chỉ dựa vào đó thì `:id` không bao giờ được làm sạch. Mọi route
 * có `:id` đều đi qua middleware này, nên đây là chỗ gắn đúng nhất.
 */
export const validateObjectId =
  (paramName = "id") =>
  (req, res, next) => {
    sanitizeParams(req, res, () => {
      const value = req.params[paramName];

      if (!mongoose.Types.ObjectId.isValid(value)) {
        res.json({
          code: "error",
          message: "Id không hợp lệ!",
        });
        return;
      }

      next();
    });
  };
