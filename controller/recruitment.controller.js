import mongoose from "mongoose";
import AccountUser from "../model/account-user.model.js";
import CandidateProfile from "../model/candidate-profile.model.js";
import City from "../model/city.model.js";
import Job from "../model/job.model.js";
import RecruitmentInvitation from "../model/recruitment-invitation.model.js";
import { sanitizePlainText } from "../helper/sanitize.helper.js";
import {
  buildCandidateRecommendationReason,
  buildSkillMatchers,
  dedupeSkills,
  escapeRegex,
  findMatchedSkills,
  toCandidateProfileDto,
} from "../helper/recruitment.helper.js";
import { publicJobFilter } from "../helper/job.helper.js";

const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

const MAX_POOL = 200;

/**
 * Gắn `displayName`/`avatar`/`cityName` cho danh sách hồ sơ bằng hai truy vấn
 * gộp (account + city), không query riêng cho từng card (N+1).
 */
const decorateProfiles = async (profiles) => {
  const userIds = [...new Set(profiles.map((item) => `${item.userId}`).filter(isValidId))];
  const cityIds = [...new Set(profiles.map((item) => `${item.city}`).filter(isValidId))];

  const [accounts, cities] = await Promise.all([
    userIds.length
      ? AccountUser.find(
          { _id: { $in: userIds } },
          { fullName: 1, avatar: 1 }
        ).lean()
      : [],
    cityIds.length ? City.find({ _id: { $in: cityIds } }, { name: 1 }).lean() : [],
  ]);

  const accountMap = new Map(accounts.map((item) => [`${item._id}`, item]));
  const cityMap = new Map(cities.map((item) => [`${item._id}`, item.name]));

  return profiles.map((profile) =>
    toCandidateProfileDto({
      profile,
      cityName: cityMap.get(`${profile.city}`) || "",
      account: accountMap.get(`${profile.userId}`) || null,
    })
  );
};

/** Phân trang an toàn dùng chung cho danh sách. */
const paginate = (requestedPage, limitItems, totalRecord) => {
  const totalPage = Math.ceil(totalRecord / limitItems);
  const page = totalPage > 0 ? Math.min(Math.max(1, requestedPage), totalPage) : 1;
  return { page, totalPage, skip: (page - 1) * limitItems };
};

/**
 * [GET] /company/candidates
 *
 * Chỉ trả hồ sơ `isDiscoverable === true`. Keyword chỉ tìm trong field được
 * phép công khai (headline, summary, technologies và họ tên chủ tài khoản).
 */
export const searchCandidates = async (req, res) => {
  try {
    const {
      keyword = "",
      technologies = "",
      position = "",
      workingForm = "",
      city = "",
      minYears,
      maxYears,
      page: requestedPage = 1,
      limitItems = 9,
    } = req.validatedQuery || {};

    const filter = { isDiscoverable: true };

    if (position) filter.position = position;
    if (workingForm) filter.workingForm = workingForm;
    if (city) filter.city = city;

    const min = Number.isFinite(Number(minYears)) ? Number(minYears) : null;
    const max = Number.isFinite(Number(maxYears)) ? Number(maxYears) : null;
    if (min !== null || max !== null) {
      filter.yearsExperience = {};
      if (min !== null) filter.yearsExperience.$gte = min;
      if (max !== null) filter.yearsExperience.$lte = max;
    }

    /* Kỹ năng: so khớp CHÍNH XÁC sau chuẩn hoá, escape regex để client không
       chèn được toán tử/pattern. */
    const skills = `${technologies}`
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (skills.length > 0) {
      filter.technologies = { $in: buildSkillMatchers(skills) };
    }

    const trimmedKeyword = sanitizePlainText(keyword, 100);
    if (trimmedKeyword) {
      const regex = new RegExp(escapeRegex(trimmedKeyword), "i");
      /* Tên hiển thị nằm ở `accounts-user`, không nằm trong hồ sơ. Giới hạn 200
         userId để keyword không quét toàn bộ collection tài khoản. */
      const owners = await AccountUser.find(
        { fullName: regex },
        { _id: 1 }
      )
        .limit(MAX_POOL)
        .lean();
      const ownerIds = owners.map((item) => `${item._id}`).filter(isValidId);

      filter.$or = [
        { headline: regex },
        { summary: regex },
        { technologies: regex },
        ...(ownerIds.length > 0 ? [{ userId: { $in: ownerIds } }] : []),
      ];
    }

    const totalRecord = await CandidateProfile.countDocuments(filter);
    const { page, totalPage, skip } = paginate(
      Number(requestedPage) || 1,
      limitItems,
      totalRecord
    );

    const profiles = await CandidateProfile.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    res.json({
      code: "success",
      message: "Tìm ứng viên thành công!",
      candidates: await decorateProfiles(profiles),
      page,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[company-candidates-search]", error.message);
    res.json({
      code: "error",
      message: "Không thể tìm ứng viên. Vui lòng thử lại!",
    });
  }
};

/**
 * [GET] /company/candidates/recommended?jobId=...
 *
 * Luật rõ ràng, không AI: ưu tiên trùng kỹ năng với technologies của job; cấp
 * bậc và hình thức làm việc chỉ là tiêu chí phụ. Chỉ lấy hồ sơ đang bật hiển
 * thị và job phải thuộc công ty đang đăng nhập.
 */
export const recommendedCandidates = async (req, res) => {
  try {
    const { jobId, page: requestedPage = 1, limitItems = 6 } =
      req.validatedQuery || {};

    const job = await Job.findOne(
      {
        _id: jobId,
        companyId: req.account.id,
        ...publicJobFilter(new Date()),
      },
      { title: 1, technologies: 1, position: 1, workingForm: 1 }
    ).lean();

    if (!job) {
      res.json({
        code: "error",
        message: "Không tìm thấy công việc thuộc công ty bạn!",
      });
      return;
    }

    const jobSkills = dedupeSkills(job.technologies);

    if (jobSkills.length === 0) {
      res.json({
        code: "success",
        message:
          "Công việc này chưa khai báo kỹ năng nên chưa thể gợi ý ứng viên phù hợp.",
        job: {
          id: `${job._id}`,
          title: sanitizePlainText(job.title, 200),
          technologies: jobSkills,
        },
        candidates: [],
        page: 1,
        totalPage: 0,
        totalRecord: 0,
      });
      return;
    }

    const profiles = await CandidateProfile.find({
      isDiscoverable: true,
      technologies: { $in: buildSkillMatchers(jobSkills) },
    })
      .sort({ updatedAt: -1, _id: -1 })
      .limit(MAX_POOL)
      .lean();

    const ranked = profiles
      .map((profile) => {
        const matchedSkills = findMatchedSkills(profile.technologies, jobSkills);
        const sameWorkingForm = profile.workingForm === job.workingForm;
        const samePosition = profile.position === job.position;
        return {
          profile,
          matchedSkills,
          sameWorkingForm,
          samePosition,
          score:
            matchedSkills.length * 10 +
            (sameWorkingForm ? 2 : 0) +
            (samePosition ? 1 : 0),
        };
      })
      .filter((item) => item.matchedSkills.length > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          `${b.profile.updatedAt || ""}`.localeCompare(`${a.profile.updatedAt || ""}`) ||
          `${a.profile._id}`.localeCompare(`${b.profile._id}`)
      );

    const totalRecord = ranked.length;
    const { page, totalPage, skip } = paginate(
      Number(requestedPage) || 1,
      limitItems,
      totalRecord
    );
    const pageItems = ranked.slice(skip, skip + limitItems);
    const candidates = await decorateProfiles(pageItems.map((item) => item.profile));

    res.json({
      code: "success",
      message: "Lấy ứng viên đề xuất thành công!",
      job: {
        id: `${job._id}`,
        title: sanitizePlainText(job.title, 200),
        technologies: jobSkills,
      },
      candidates: candidates.map((candidate, index) => ({
        ...candidate,
        matchedSkills: pageItems[index].matchedSkills,
        reason: buildCandidateRecommendationReason({
          matchedSkills: pageItems[index].matchedSkills,
          sameWorkingForm: pageItems[index].sameWorkingForm,
          samePosition: pageItems[index].samePosition,
        }),
      })),
      page,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[company-candidates-recommended]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy ứng viên đề xuất. Vui lòng thử lại!",
    });
  }
};


/**
 * [GET] /company/candidates/:id — chi tiết hồ sơ công khai.
 * Truy cập trực tiếp bằng ID cũng không vượt qua được trạng thái ẩn.
 */
export const candidateDetail = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      res.json({ code: "error", message: "Id không hợp lệ!" });
      return;
    }

    const profile = await CandidateProfile.findOne({
      _id: req.params.id,
      isDiscoverable: true,
    }).lean();

    if (!profile) {
      res.json({
        code: "error",
        message: "Không tìm thấy hồ sơ hoặc hồ sơ đã được ứng viên ẩn!",
      });
      return;
    }

    const account = isValidId(profile.userId)
      ? await AccountUser.findOne(
          { _id: profile.userId },
          { fullName: 1, avatar: 1 }
        ).lean()
      : null;
    const city = isValidId(profile.city)
      ? await City.findOne({ _id: profile.city }, { name: 1 }).lean()
      : null;

    const pendingInvitation = await RecruitmentInvitation.findOne(
      {
        companyId: req.account.id,
        userId: profile.userId,
        status: "pending",
      },
      { jobId: 1, status: 1, createdAt: 1 }
    ).lean();

    res.json({
      code: "success",
      message: "Lấy hồ sơ ứng viên thành công!",
      candidate: toCandidateProfileDto({
        profile,
        cityName: city?.name || "",
        account,
      }),
      pendingInvitation: pendingInvitation
        ? {
            id: `${pendingInvitation._id}`,
            jobId: `${pendingInvitation.jobId}`,
            status: pendingInvitation.status,
          }
        : null,
    });
  } catch (error) {
    console.error("[company-candidate-detail]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy hồ sơ ứng viên. Vui lòng thử lại!",
    });
  }
};

/** [GET] /company/job/options — danh sách job của chính công ty cho form mời. */
export const jobOptions = async (req, res) => {
  try {
    const jobs = await Job.find(
      {
        companyId: req.account.id,
        status: { $ne: "removed" },
        $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
      },
      { title: 1, position: 1 }
    )
      .sort({ createdAt: -1, _id: -1 })
      .limit(MAX_POOL)
      .lean();

    res.json({
      code: "success",
      message: "Lấy danh sách công việc thành công!",
      jobs: jobs.map((job) => ({
        id: `${job._id}`,
        title: sanitizePlainText(job.title, 200),
        position: sanitizePlainText(job.position, 50),
      })),
    });
  } catch (error) {
    console.error("[company-job-options]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy danh sách công việc. Vui lòng thử lại!",
    });
  }
};


/** [GET] /company/invitations — lời mời công ty đã gửi. */
export const listInvitations = async (req, res) => {
  try {
    const { status = "", page: requestedPage = 1, limitItems = 10 } =
      req.validatedQuery || {};

    const filter = { companyId: req.account.id };
    if (status) filter.status = status;

    const totalRecord = await RecruitmentInvitation.countDocuments(filter);
    const { page, totalPage, skip } = paginate(
      Number(requestedPage) || 1,
      limitItems,
      totalRecord
    );

    const records = await RecruitmentInvitation.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limitItems)
      .lean();

    const jobIds = [...new Set(records.map((item) => `${item.jobId}`).filter(isValidId))];
    const userIds = [...new Set(records.map((item) => `${item.userId}`).filter(isValidId))];

    const [jobs, users] = await Promise.all([
      jobIds.length ? Job.find({ _id: { $in: jobIds } }, { title: 1 }).lean() : [],
      userIds.length
        ? AccountUser.find(
            { _id: { $in: userIds } },
            { fullName: 1, avatar: 1 }
          ).lean()
        : [],
    ]);
    const jobMap = new Map(jobs.map((job) => [`${job._id}`, job]));
    const userMap = new Map(users.map((user) => [`${user._id}`, user]));

    res.json({
      code: "success",
      message: "Lấy lời mời đã gửi thành công!",
      invitations: records.map((item) => {
        const job = jobMap.get(`${item.jobId}`) || null;
        const user = userMap.get(`${item.userId}`) || null;
        return {
          id: `${item._id}`,
          message: sanitizePlainText(item.message, 1000),
          status: item.status,
          createdAt: item.createdAt || null,
          respondedAt: item.respondedAt || null,
          // Job đã bị xoá: trả null để FE hiển thị trạng thái thay vì crash.
          job: job
            ? { id: `${job._id}`, title: sanitizePlainText(job.title, 200) }
            : null,
          candidate: {
            displayName: sanitizePlainText(user?.fullName, 100),
            avatar: user?.avatar || "",
          },
        };
      }),
      page,
      totalPage,
      totalRecord,
    });
  } catch (error) {
    console.error("[company-invitations-list]", error.message);
    res.json({
      code: "error",
      message: "Không thể lấy lời mời đã gửi. Vui lòng thử lại!",
    });
  }
};

/**
 * [POST] /company/invitations
 *
 * Chỉ mời được hồ sơ đang bật hiển thị và job thuộc chính công ty. Unique index
 * (companyId + userId + jobId) là lớp chặn cuối cho hai request gửi song song.
 */
export const createInvitation = async (req, res) => {
  try {
    const { candidateId, jobId } = req.body;

    const profile = await CandidateProfile.findOne(
      { _id: candidateId, isDiscoverable: true },
      { userId: 1 }
    ).lean();

    if (!profile) {
      res.json({
        code: "error",
        message: "Hồ sơ ứng viên không tồn tại hoặc đã được ứng viên ẩn!",
      });
      return;
    }

    const job = await Job.findOne(
      {
        _id: jobId,
        companyId: req.account.id,
        ...publicJobFilter(new Date()),
      },
      { _id: 1 }
    ).lean();

    if (!job) {
      res.json({
        code: "error",
        message: "Công việc không thuộc công ty bạn hoặc đã hết hạn / bị gỡ!",
      });
      return;
    }

    const message = sanitizePlainText(req.body.message, 1000);

    let record;
    try {
      record = await RecruitmentInvitation.create({
        companyId: req.account.id,
        userId: profile.userId,
        jobId,
        message,
      });
    } catch (error) {
      if (error?.code === 11000) {
        res.json({
          code: "error",
          message: "Bạn đã gửi lời mời cho ứng viên này ở công việc này rồi!",
        });
        return;
      }
      throw error;
    }

    res.json({
      code: "success",
      message: "Đã gửi lời mời ứng tuyển!",
      invitation: {
        id: `${record._id}`,
        status: record.status,
        createdAt: record.createdAt || null,
      },
    });
  } catch (error) {
    console.error("[company-invitation-create]", error.message);
    res.json({
      code: "error",
      message: "Không thể gửi lời mời. Vui lòng thử lại!",
    });
  }
};

/**
 * [PATCH] /company/invitations/:id — công ty chỉ rút được lời mời `pending`
 * của chính mình. Điều kiện owner + status nằm trong CÙNG câu update.
 */
export const withdrawInvitation = async (req, res) => {
  try {
    if (!isValidId(req.params.id)) {
      res.json({ code: "error", message: "Id không hợp lệ!" });
      return;
    }

    const updated = await RecruitmentInvitation.findOneAndUpdate(
      {
        _id: req.params.id,
        companyId: req.account.id,
        status: "pending",
      },
      { $set: { status: "withdrawn" } },
      { new: true }
    ).lean();

    if (!updated) {
      const exists = await RecruitmentInvitation.exists({
        _id: req.params.id,
        companyId: req.account.id,
      });

      res.json({
        code: "error",
        message: exists
          ? "Lời mời đã được phản hồi hoặc không còn chờ xử lý!"
          : "Không tìm thấy lời mời!",
      });
      return;
    }

    res.json({
      code: "success",
      message: "Đã rút lời mời!",
      invitation: { id: `${updated._id}`, status: updated.status },
    });
  } catch (error) {
    console.error("[company-invitation-withdraw]", error.message);
    res.json({
      code: "error",
      message: "Không thể rút lời mời. Vui lòng thử lại!",
    });
  }
};

