import mongoose from "mongoose";
import AccountCompany from "../model/account-company.model.js";
import AccountUser from "../model/account-user.model.js";
import CandidateProfile from "../model/candidate-profile.model.js";
import City from "../model/city.model.js";
import Job from "../model/job.model.js";
import RecruitmentInvitation from "../model/recruitment-invitation.model.js";
import { sanitizePlainText } from "../helper/sanitize.helper.js";
import { publicJobFilter } from "../helper/job.helper.js";
import { createNotification } from "../service/credit.service.js";
import { queueInvitationResponseEmail } from "../service/email.service.js";
import {
  buildCompanyRecommendationReason,
  buildSkillMatchers,
  dedupeSkills,
  findMatchedSkills,
  getMissingProfileFields,
  toCandidateProfileDto,
} from "../helper/recruitment.helper.js";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const PROFILE_UPDATE_FIELDS = [
  "headline",
  "summary",
  "technologies",
  "position",
  "yearsExperience",
  "city",
  "workingForm",
  "expectedSalaryMin",
  "expectedSalaryMax",
  "expectedSalaryCurrency",
];

const findCityName = async (cityId) => {
  if (!isValidId(cityId)) return "";
  const city = await City.findOne({ _id: cityId }, { name: 1 }).lean();
  return sanitizePlainText(city?.name, 100);
};

/** Chỉ lấy đúng field được phép hiển thị của account, không lấy toàn document. */
const findDisplayAccount = async (userId) => {
  if (!isValidId(userId)) return null;
  return AccountUser.findOne({ _id: userId }, { fullName: 1, avatar: 1 }).lean();
};

export const getProfile = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const profile = await CandidateProfile.findOne({
      userId: req.account.id,
    }).lean();

    const [account, cityName] = await Promise.all([
      findDisplayAccount(req.account.id),
      findCityName(profile?.city),
    ]);

    res.json({
      code: "success",
      message: "Lấy hồ sơ tìm việc thành công!",
      profile: profile
        ? toCandidateProfileDto({ profile, cityName, account })
        : null,
      missingFields: getMissingProfileFields(profile || {}),
    });
  } catch (error) {
    console.error("[candidate-profile-get]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy hồ sơ. Vui lòng thử lại!",
    });
  }
};

/**
 * [PATCH] /user/candidate-profile
 *
 * - `userId` LUÔN lấy từ phiên đăng nhập, không đọc từ body.
 * - Lưu nháp cho phép thiếu field; chỉ khi `isDiscoverable === true` mới kiểm
 *   tra field tối thiểu và trả về danh sách field cần bổ sung.
 * - Tắt hiển thị có hiệu lực ngay vì mọi truy vấn của công ty đều lọc
 *   `isDiscoverable: true`.
 */
export const patchProfile = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const userId = req.account.id;
    const update = {};

    for (const key of PROFILE_UPDATE_FIELDS) {
      if (req.body[key] !== undefined) update[key] = req.body[key];
    }

    if (update.headline !== undefined) {
      update.headline = sanitizePlainText(update.headline, 120);
    }
    if (update.summary !== undefined) {
      update.summary = sanitizePlainText(update.summary, 2000);
    }
    if (update.technologies !== undefined) {
      update.technologies = dedupeSkills(update.technologies);
    }
    if (update.position !== undefined) {
      update.position = sanitizePlainText(update.position, 50);
    }
    if (update.workingForm !== undefined) {
      update.workingForm = sanitizePlainText(update.workingForm, 50);
    }
    if (update.city !== undefined) {
      update.city = `${update.city || ""}`.trim();
      if (update.city && !isValidId(update.city)) {
        res.json({ code: "error", message: "Thành phố không hợp lệ!" });
        return;
      }
      if (update.city) {
        const city = await City.findOne({ _id: update.city }, { _id: 1 }).lean();
        if (!city) {
          res.json({ code: "error", message: "Thành phố không tồn tại!" });
          return;
        }
      }
    }
    if (update.yearsExperience !== undefined) {
      update.yearsExperience = Number(update.yearsExperience) || 0;
    }
    if (update.expectedSalaryMin !== undefined) {
      update.expectedSalaryMin = Number(update.expectedSalaryMin) || 0;
    }
    if (update.expectedSalaryMax !== undefined) {
      update.expectedSalaryMax = Number(update.expectedSalaryMax) || 0;
    }
    if (update.expectedSalaryCurrency !== undefined) {
      // Giữ nguyên loại tiền người dùng chọn; KHÔNG quy đổi số tiền gốc.
      update.expectedSalaryCurrency = `${update.expectedSalaryCurrency || "USD"}`
        .toUpperCase()
        .trim();
    }

    const existing = await CandidateProfile.findOne({ userId }).lean();
    const wantsDiscoverable = req.body.isDiscoverable;

    /* Lương mong muốn: validate chéo với dữ liệu đã lưu khi client chỉ gửi một
       đầu. Không so sánh/đổi tiền tệ vì chưa có quy tắc so sánh đúng. */
    const nextSalaryMin =
      update.expectedSalaryMin !== undefined
        ? Number(update.expectedSalaryMin) || 0
        : Number(existing?.expectedSalaryMin) || 0;
    const nextSalaryMax =
      update.expectedSalaryMax !== undefined
        ? Number(update.expectedSalaryMax) || 0
        : Number(existing?.expectedSalaryMax) || 0;
    if (nextSalaryMin > 0 && nextSalaryMax > 0 && nextSalaryMin > nextSalaryMax) {
      res.json({
        code: "error",
        message:
          "Lương mong muốn tối đa phải lớn hơn hoặc bằng lương tối thiểu!",
      });
      return;
    }

    if (wantsDiscoverable === true) {
      const missingFields = getMissingProfileFields({
        ...(existing || {}),
        ...update,
      });

      if (missingFields.length > 0) {
        res.json({
          code: "error",
          message:
            "Hồ sơ chưa đủ thông tin tối thiểu để nhà tuyển dụng tìm thấy. Vui lòng bổ sung các mục còn thiếu!",
          missingFields,
        });
        return;
      }
    }

    if (wantsDiscoverable !== undefined) {
      update.isDiscoverable = wantsDiscoverable === true;
    }

    /* `$setOnInsert` không được chứa field đã có trong `$set`: Mongo báo lỗi
       "conflict" khi upsert. Vì vậy chỉ thêm mặc định khi client không gửi
       trạng thái hiển thị. */
    const updateOps = { $set: update };
    if (update.isDiscoverable === undefined) {
      updateOps.$setOnInsert = { isDiscoverable: false };
    }

    const record = await CandidateProfile.findOneAndUpdate(
      { userId },
      updateOps,
      { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();

    const [account, cityName] = await Promise.all([
      findDisplayAccount(userId),
      findCityName(record.city),
    ]);

    res.json({
      code: "success",
      message:
        update.isDiscoverable === true
          ? "Đã bật hiển thị hồ sơ cho nhà tuyển dụng!"
          : update.isDiscoverable === false
          ? "Đã tắt hiển thị hồ sơ!"
          : "Đã lưu hồ sơ tìm việc!",
      profile: toCandidateProfileDto({ profile: record, cityName, account }),
      missingFields: getMissingProfileFields(record),
    });
  } catch (error) {
    console.error("[candidate-profile-patch]", error.message);
    res.json({
      code: "error",
      message: "Không thể lưu hồ sơ. Vui lòng thử lại!",
    });
  }
};

/** Công ty mới có việc làm — phần "khám phá chung" khi hồ sơ thiếu dữ liệu. */
const buildExploreCompanies = async (limitItems) => {
  const now = new Date();
  const groups = await Job.aggregate([
    // Chỉ đếm tin còn hiển thị công khai (chưa gỡ, chưa hết hạn).
    { $match: { companyId: { $type: "string" }, ...publicJobFilter(now) } },
    {
      $group: {
        _id: "$companyId",
        totalJob: { $sum: 1 },
        latestJobAt: { $max: "$createdAt" },
      },
    },
    { $sort: { latestJobAt: -1, _id: 1 } },
    { $limit: limitItems },
  ]);

  const companyIds = groups
    .map((item) => item._id)
    .filter((id) => isValidId(id));

  if (companyIds.length === 0) return [];

  const companies = await AccountCompany.find(
    { _id: { $in: companyIds } },
    { companyName: 1, logo: 1, city: 1 }
  ).lean();

  const cityIds = companies.map((item) => item.city).filter(isValidId);
  const cities = cityIds.length
    ? await City.find({ _id: { $in: cityIds } }, { name: 1 }).lean()
    : [];
  const cityMap = new Map(cities.map((city) => [`${city._id}`, city.name]));

  const companyMap = new Map(
    companies.map((company) => [`${company._id}`, company])
  );

  return groups
    .map((group) => {
      const company = companyMap.get(`${group._id}`);
      if (!company) return null;
      return {
        id: `${company._id}`,
        companyName: sanitizePlainText(company.companyName, 200),
        logo: company.logo || "",
        cityName: sanitizePlainText(cityMap.get(`${company.city}`), 100),
        totalJob: Number(group.totalJob) || 0,
        matchedJobCount: 0,
        matchedSkills: [],
        reason: "Công ty đang tuyển dụng",
      };
    })
    .filter(Boolean);
};

/**
 * [GET] /user/recommended-companies
 *
 * Đề xuất dựa trên kỹ năng trong hồ sơ, nhóm theo công ty (không trùng).
 * Hồ sơ hiển thị hay ẩn không ảnh hưởng: ứng viên vẫn nhận được đề xuất.
 */
export const recommendedCompanies = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const { page = 1, limitItems = 6 } = req.validatedQuery || {};
    const profile = await CandidateProfile.findOne({
      userId: req.account.id,
    }).lean();

    const skills = dedupeSkills(profile?.technologies);
    const missingFields = getMissingProfileFields(profile || {});

    if (skills.length === 0) {
      res.json({
        code: "success",
        message:
          "Hồ sơ của bạn chưa có kỹ năng nào nên chưa thể gợi ý công ty phù hợp.",
        needsProfile: true,
        missingFields,
        companies: [],
        explore: await buildExploreCompanies(6),
        page: 1,
        totalPage: 0,
        totalRecord: 0,
      });
      return;
    }

    /* Chỉ lấy job có công nghệ trùng CHÍNH XÁC sau chuẩn hoá: "React" không
       được coi là "ReactJS". Regex neo hai đầu, escape ký tự đặc biệt. */
    const matchers = buildSkillMatchers(skills);
    const now = new Date();
    const jobs = await Job.find(
      { ...publicJobFilter(now), technologies: { $in: matchers } },
      {
        companyId: 1,
        title: 1,
        technologies: 1,
        position: 1,
        workingForm: 1,
        createdAt: 1,
      }
    )
      .sort({ createdAt: -1, _id: -1 })
      .limit(300)
      .lean();

    // Nhóm theo công ty ngay trên server: client không nhận công ty trùng.
    const grouped = new Map();

    for (const job of jobs) {
      if (!isValidId(job.companyId)) continue;
      const key = `${job.companyId}`;
      const entry = grouped.get(key) || {
        companyId: key,
        matchedJobCount: 0,
        matchedSkills: new Set(),
        sampleJob: null,
      };

      entry.matchedJobCount += 1;
      for (const skill of findMatchedSkills(skills, job.technologies)) {
        entry.matchedSkills.add(skill);
      }
      if (!entry.sampleJob) {
        entry.sampleJob = {
          id: `${job._id}`,
          title: sanitizePlainText(job.title, 200),
        };
      }

      grouped.set(key, entry);
    }

    const companyIds = [...grouped.keys()];
    const companies = companyIds.length
      ? await AccountCompany.find(
          { _id: { $in: companyIds } },
          { companyName: 1, logo: 1, city: 1 }
        ).lean()
      : [];

    const cityIds = companies.map((item) => item.city).filter(isValidId);
    const cities = cityIds.length
      ? await City.find({ _id: { $in: cityIds } }, { name: 1 }).lean()
      : [];
    const cityMap = new Map(cities.map((city) => [`${city._id}`, city.name]));

    // Tổng số job của từng công ty: một aggregate, không query theo từng card.
    const totals = companyIds.length
      ? await Job.aggregate([
          { $match: { companyId: { $in: companyIds }, ...publicJobFilter(now) } },
          { $group: { _id: "$companyId", total: { $sum: 1 } } },
        ])
      : [];
    const totalMap = new Map(
      totals.map((item) => [`${item._id}`, Number(item.total) || 0])
    );

    const ranked = companies
      .map((company) => {
        const entry = grouped.get(`${company._id}`);
        if (!entry) return null;
        const matchedSkills = [...entry.matchedSkills];
        return {
          id: `${company._id}`,
          companyName: sanitizePlainText(company.companyName, 200),
          logo: company.logo || "",
          cityName: sanitizePlainText(cityMap.get(`${company.city}`), 100),
          totalJob: totalMap.get(`${company._id}`) || entry.matchedJobCount,
          matchedJobCount: entry.matchedJobCount,
          matchedSkills,
          reason: buildCompanyRecommendationReason({
            matchedJobCount: entry.matchedJobCount,
            matchedSkills,
          }),
          sampleJob: entry.sampleJob,
        };
      })
      .filter(Boolean)
      .sort(
        (a, b) =>
          b.matchedJobCount - a.matchedJobCount ||
          b.matchedSkills.length - a.matchedSkills.length ||
          a.companyName.localeCompare(b.companyName, "vi")
      );

    const totalRecord = ranked.length;
    const totalPage = Math.ceil(totalRecord / limitItems);
    const safePage = totalPage > 0 ? Math.min(page, totalPage) : 1;
    const start = (safePage - 1) * limitItems;

    res.json({
      code: "success",
      message: "Lấy công ty đề xuất thành công!",
      needsProfile: false,
      missingFields,
      companies: ranked.slice(start, start + limitItems),
      explore: [],
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[recommended-companies]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy công ty đề xuất. Vui lòng thử lại!",
    });
  }
};

/**
 * [GET] /user/invitations — hộp thư lời mời của ứng viên đang đăng nhập.
 * Chỉ trả thông tin tối thiểu để ứng viên quyết định, không kèm hồ sơ công ty
 * hay dữ liệu liên hệ của chính mình.
 */
export const listInvitations = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const { status = "", page = 1, limitItems = 10 } =
      req.validatedQuery || {};
    const filter = { userId: req.account.id };
    if (status) filter.status = status;

    const totalRecord = await RecruitmentInvitation.countDocuments(filter);
    const totalPage = Math.ceil(totalRecord / limitItems);
    const safePage = totalPage > 0 ? Math.min(page, totalPage) : 1;

    const records = await RecruitmentInvitation.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((safePage - 1) * limitItems)
      .limit(limitItems)
      .lean();

    const jobIds = [
      ...new Set(records.map((item) => `${item.jobId}`).filter(isValidId)),
    ];
    const jobs = jobIds.length
      ? await Job.find(
          { _id: { $in: jobIds } },
          {
            title: 1,
            companyId: 1,
            position: 1,
            workingForm: 1,
            salaryMin: 1,
            salaryMax: 1,
            currency: 1,
          }
        ).lean()
      : [];
    const jobMap = new Map(jobs.map((job) => [`${job._id}`, job]));

    const companyIds = [
      ...new Set(
        [
          ...records.map((item) => `${item.companyId}`),
          ...jobs.map((job) => `${job.companyId}`),
        ].filter(isValidId)
      ),
    ];
    const companies = companyIds.length
      ? await AccountCompany.find(
          { _id: { $in: companyIds } },
          { companyName: 1, logo: 1 }
        ).lean()
      : [];
    const companyMap = new Map(
      companies.map((company) => [`${company._id}`, company])
    );

    const invitations = records.map((item) => {
      const job = jobMap.get(`${item.jobId}`) || null;
      const company = companyMap.get(`${item.companyId}`) || null;

      return {
        id: `${item._id}`,
        message: sanitizePlainText(item.message, 1000),
        status: item.status,
        createdAt: item.createdAt || null,
        respondedAt: item.respondedAt || null,
        company: company
          ? {
              id: `${company._id}`,
              companyName: sanitizePlainText(company.companyName, 200),
              logo: company.logo || "",
            }
          : null,
        // Job đã bị xoá: trả null để FE hiển thị "công việc không còn tồn tại".
        job: job
          ? {
              id: `${job._id}`,
              title: sanitizePlainText(job.title, 200),
              position: sanitizePlainText(job.position, 100),
              workingForm: sanitizePlainText(job.workingForm, 100),
              salaryMin: Number(job.salaryMin) || 0,
              salaryMax: Number(job.salaryMax) || 0,
              currency: job.currency || "USD",
            }
          : null,
      };
    });

    res.json({
      code: "success",
      message: "Lấy lời mời tuyển dụng thành công!",
      invitations,
      page: safePage,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[user-invitations]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy lời mời tuyển dụng. Vui lòng thử lại!",
    });
  }
};

/**
 * [PATCH] /user/invitations/:id
 *
 * Chỉ chủ sở hữu lời mời và chỉ khi đang `pending` mới đổi được trạng thái.
 * Điều kiện chủ sở hữu + trạng thái nằm trong CÙNG câu update để hai request
 * đồng thời không ghi đè nhau. Chấp nhận lời mời KHÔNG tạo CV và không trả
 * email/số điện thoại.
 */
export const respondInvitation = async (req, res) => {
  try {
    if (!isValidId(req.account?.id)) {
      res.json({ code: "error", message: "Tài khoản không hợp lệ!" });
      return;
    }

    const invitationId = req.params.id;
    if (!isValidId(invitationId)) {
      res.json({ code: "error", message: "Id không hợp lệ!" });
      return;
    }

    const status = req.body.status;
    const respondedAt = new Date();

    const updated = await RecruitmentInvitation.findOneAndUpdate(
      { _id: invitationId, userId: req.account.id, status: "pending" },
      { $set: { status, respondedAt } },
      { new: true }
    ).lean();

    if (!updated) {
      const exists = await RecruitmentInvitation.exists({
        _id: invitationId,
        userId: req.account.id,
      });

      res.json({
        code: "error",
        message: exists
          ? "Lời mời đã được phản hồi hoặc không còn chờ xử lý!"
          : "Không tìm thấy lời mời!",
      });
      return;
    }

    // Báo cho công ty biết ứng viên đã phản hồi (in-app + email).
    const candidateName = sanitizePlainText(req.account.fullName, 100) || "Ứng viên";
    const job = isValidId(updated.jobId)
      ? await Job.findById(updated.jobId, { title: 1 }).lean().catch(() => null)
      : null;
    const jobTitle = sanitizePlainText(job?.title, 200) || "tin tuyển dụng";
    const accepted = status === "accepted";
    await createNotification({
      companyId: updated.companyId,
      type: "invitation_response",
      title: "Ứng viên phản hồi lời mời",
      message: `${candidateName} đã ${accepted ? "chấp nhận" : "từ chối"} lời mời ứng tuyển vào tin "${jobTitle}".`,
      jobId: `${updated.jobId || ""}`,
      meta: {
        invitationId: `${updated._id}`,
        candidateName,
        status: updated.status,
      },
    });
    queueInvitationResponseEmail({
      companyId: updated.companyId,
      jobId: `${updated.jobId || ""}`,
      candidateName,
      status: updated.status,
      respondedAt: updated.respondedAt || respondedAt,
    }).catch(() => undefined);

    res.json({
      code: "success",
      message:
        status === "accepted"
          ? "Đã chấp nhận lời mời. Hãy ứng tuyển vào công việc nếu bạn muốn gửi CV!"
          : "Đã từ chối lời mời!",
      invitation: {
        id: `${updated._id}`,
        status: updated.status,
        respondedAt: updated.respondedAt || respondedAt,
      },
    });
  } catch (error) {
    console.error("[user-invitation-respond]", error.message);
    res.json({
      code: "error",
      message: "Không thể phản hồi lời mời. Vui lòng thử lại!",
    });
  }
};
