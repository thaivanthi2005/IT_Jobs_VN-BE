import mongoose from "mongoose";
import { INVITATION_STATUSES } from "../config/recruitment.js";

/**
 * Lời mời ứng tuyển vào một job cụ thể (collection `recruitment-invitations`).
 *
 * Đây chỉ là lời mời: chấp nhận lời mời KHÔNG tạo bản ghi `cvs`, không gửi CV
 * và không tiết lộ email/số điện thoại của ứng viên.
 */
const schema = new mongoose.Schema(
  {
    companyId: String,
    userId: String,
    jobId: String,
    // Lời nhắn ngắn, text thuần (sanitize ở controller)
    message: String,
    status: {
      type: String,
      enum: INVITATION_STATUSES,
      default: "pending",
    },
    respondedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
  }
);

/* Một cặp công ty + ứng viên + job chỉ có MỘT lời mời. Index là lớp chặn cuối
   cho hai request gửi song song đã cùng vượt qua bước kiểm tra ở controller. */
schema.index({ companyId: 1, userId: 1, jobId: 1 }, { unique: true });

/* Danh sách lời mời đã gửi của công ty và hộp thư của ứng viên. */
schema.index({ companyId: 1, status: 1, createdAt: -1 });
schema.index({ userId: 1, status: 1, createdAt: -1 });

const RecruitmentInvitation = mongoose.model(
  "RecruitmentInvitation",
  schema,
  "recruitment-invitations"
);

export default RecruitmentInvitation;
