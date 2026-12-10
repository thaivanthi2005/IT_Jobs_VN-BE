import { sanitizePlainText } from "./sanitize.helper.js";
import {
  POSITION_VALUES,
  WORKING_FORM_VALUES,
} from "../config/recruitment.js";

/**
 * Chuẩn hoá một tên công nghệ để SO KHỚP: trim, gộp khoảng trắng, lowercase.
 * Nhãn hiển thị vẫn giữ nguyên chữ gốc của người dùng (xem `dedupeSkills`).
 */
export const normalizeSkill = (value) =>
  `${value ?? ""}`.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Làm sạch + loại trùng danh sách công nghệ, giữ nhãn hiển thị dễ đọc.
 * So sánh trùng theo dạng chuẩn hoá nên "React" và "react" chỉ còn một mục.
 */
export const dedupeSkills = (list, maxItems = 20) => {
  const seen = new Set();
  const output = [];

  for (const item of Array.isArray(list) ? list : []) {
    const label = sanitizePlainText(item, 50);
    const key = normalizeSkill(label);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    output.push(label);
    if (output.length >= maxItems) break;
  }

  return output;
};

// Escape ký tự đặc biệt của Regex để chống ReDoS / Regex Injection
export const escapeRegex = (text) =>
  `${text}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Regex so khớp CHÍNH XÁC một công nghệ (không phân biệt hoa/thường).
 * Chỉ dùng sau khi đã chuẩn hoá: "React" không được coi là "ReactJS".
 */
export const buildSkillMatchers = (skills) =>
  dedupeSkills(skills)
    .map((skill) => normalizeSkill(skill))
    .filter(Boolean)
    .map((skill) => new RegExp(`^${escapeRegex(skill)}$`, "i"));

/**
 * Tìm các công nghệ trùng giữa hồ sơ và job.
 * Trả về NHÃN của hồ sơ ứng viên để hiển thị lý do đề xuất.
 */
export const findMatchedSkills = (profileSkills, jobSkills) => {
  const jobKeys = new Set(
    dedupeSkills(jobSkills).map((skill) => normalizeSkill(skill))
  );

  return dedupeSkills(profileSkills).filter((skill) =>
    jobKeys.has(normalizeSkill(skill))
  );
};

/**
 * Field tối thiểu để bật "Cho phép nhà tuyển dụng tìm thấy hồ sơ".
 * Chỉ dùng cho thao tác BẬT; lưu nháp vẫn cho phép thiếu field.
 */
export const getMissingProfileFields = (profile = {}) => {
  const missing = [];

  if (!sanitizePlainText(profile?.headline, 120)) missing.push("headline");
  if (dedupeSkills(profile?.technologies).length === 0) {
    missing.push("technologies");
  }
  if (!POSITION_VALUES.includes(profile?.position)) missing.push("position");
  if (!WORKING_FORM_VALUES.includes(profile?.workingForm)) {
    missing.push("workingForm");
  }

  const years = Number(profile?.yearsExperience);
  if (!Number.isFinite(years) || years < 0) missing.push("yearsExperience");

  return missing;
};

/** Lý do ngắn gọn, chỉ dựa trên dữ liệu thật đã so khớp (không bịa %). */
export const buildCandidateRecommendationReason = ({
  matchedSkills = [],
  sameWorkingForm = false,
  samePosition = false,
} = {}) => {
  const reasons = [];

  if (matchedSkills.length > 0) {
    reasons.push(
      `Trùng ${matchedSkills.length} kỹ năng: ${matchedSkills
        .slice(0, 4)
        .join(", ")}`
    );
  }
  if (sameWorkingForm) reasons.push("Cùng hình thức làm việc");
  if (samePosition) reasons.push("Cùng cấp bậc");

  return reasons.join(" · ") || "Hồ sơ đang mở để nhà tuyển dụng tìm thấy";
};

/** Lý do đề xuất công ty cho ứng viên. */
export const buildCompanyRecommendationReason = ({
  matchedJobCount = 0,
  matchedSkills = [],
} = {}) => {
  if (matchedJobCount > 0 && matchedSkills.length > 0) {
    return `Có ${matchedJobCount} vị trí sử dụng ${matchedSkills
      .slice(0, 4)
      .join(", ")}`;
  }
  if (matchedJobCount > 0) return `Có ${matchedJobCount} vị trí phù hợp`;
  return "Công ty đang tuyển dụng";
};

/** DTO công khai cho một công nghệ gửi ra client. */
export const publicSkills = (skills) =>
  dedupeSkills(skills).map((skill) => sanitizePlainText(skill, 50));

/**
 * DTO hồ sơ ứng viên dùng CHUNG cho chủ sở hữu và nhà tuyển dụng.
 *
 * Không bao giờ chứa email, số điện thoại, file CV, password/token hay toàn bộ
 * account document. `displayName`/`avatar` được truyền vào từ projection của
 * `accounts-user` (chỉ `fullName` + `avatar`), không phải từ hồ sơ tìm việc.
 */
export const toCandidateProfileDto = ({
  profile,
  cityName = "",
  account = null,
}) => {
  const min = Number(profile?.expectedSalaryMin);
  const max = Number(profile?.expectedSalaryMax);

  return {
    id: `${profile?._id ?? ""}`,
    displayName: sanitizePlainText(account?.fullName, 100),
    avatar: account?.avatar || "",
    headline: sanitizePlainText(profile?.headline, 120),
    summary: sanitizePlainText(profile?.summary, 2000),
    technologies: dedupeSkills(profile?.technologies),
    position: sanitizePlainText(profile?.position, 50),
    yearsExperience: Number.isFinite(Number(profile?.yearsExperience))
      ? Math.max(0, Number(profile.yearsExperience))
      : 0,
    city: profile?.city ? `${profile.city}` : "",
    cityName: sanitizePlainText(cityName, 100),
    workingForm: sanitizePlainText(profile?.workingForm, 50),
    expectedSalaryMin: Number.isFinite(min) && min >= 0 ? min : 0,
    expectedSalaryMax: Number.isFinite(max) && max >= 0 ? max : 0,
    expectedSalaryCurrency: profile?.expectedSalaryCurrency || "USD",
    isDiscoverable: profile?.isDiscoverable === true,
    updatedAt: profile?.updatedAt || null,
  };
};

