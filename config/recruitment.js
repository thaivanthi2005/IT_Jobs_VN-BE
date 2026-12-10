/**
 * Danh mục dùng chung cho tính năng tuyển dụng hai chiều.
 *
 * Giá trị phải khớp với `positionList` / `workingFormList` ở Frontend
 * (`src/config/variable.ts`) để hồ sơ ứng viên và tin tuyển dụng so khớp được.
 */

export const POSITION_VALUES = [
  "intern",
  "fresher",
  "junior",
  "middle",
  "senior",
  "manager",
];

export const WORKING_FORM_VALUES = ["office", "remote", "flexible"];

export const INVITATION_STATUSES = [
  "pending",
  "accepted",
  "declined",
  "withdrawn",
];

/** Trạng thái công ty được phép đặt (chỉ rút lời mời còn chờ). */
export const COMPANY_INVITATION_STATUSES = ["withdrawn"];

/** Trạng thái ứng viên được phép phản hồi. */
export const CANDIDATE_INVITATION_STATUSES = ["accepted", "declined"];

/** Nhãn tiếng Việt của field hồ sơ, dùng khi báo "còn thiếu field nào". */
export const PROFILE_FIELD_LABELS = {
  headline: "Chức danh mong muốn",
  summary: "Giới thiệu bản thân",
  technologies: "Kỹ năng/công nghệ",
  position: "Cấp bậc",
  yearsExperience: "Số năm kinh nghiệm",
  city: "Thành phố",
  workingForm: "Hình thức làm việc",
};
