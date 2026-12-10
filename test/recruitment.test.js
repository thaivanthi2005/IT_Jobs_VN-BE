import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import CandidateProfile from "../model/candidate-profile.model.js";
import AccountCompany from "../model/account-company.model.js";
import AccountUser from "../model/account-user.model.js";
import Job from "../model/job.model.js";
import RecruitmentInvitation from "../model/recruitment-invitation.model.js";
import City from "../model/city.model.js";
import {
  buildCandidateRecommendationReason,
  dedupeSkills,
  findMatchedSkills,
  getMissingProfileFields,
  normalizeSkill,
  toCandidateProfileDto,
} from "../helper/recruitment.helper.js";
import { patchProfile } from "../controller/candidate.controller.js";
import { recommendedCompanies } from "../controller/candidate.controller.js";
import {
  candidateDetail,
  createInvitation,
  searchCandidates,
  withdrawInvitation,
} from "../controller/recruitment.controller.js";
import { respondInvitation } from "../controller/candidate.controller.js";

const oid = (suffix) => `0123456789abcdef${suffix}`.slice(0, 24).padEnd(24, "0");
const USER_ID = oid("01");
const COMPANY_ID = oid("02");
const OTHER_COMPANY_ID = oid("03");
const PROFILE_ID = oid("04");
const JOB_ID = oid("05");
const CITY_ID = oid("06");

/** Query-like object supporting the chained calls used by controllers. */
const chain = (result) => {
  const query = {
    sort() {
      return query;
    },
    skip() {
      return query;
    },
    limit() {
      return query;
    },
    select() {
      return query;
    },
    lean: async () => result,
  };
  return query;
};

const capture = () => {
  const state = { body: null, status: null };
  return {
    state,
    res: {
      json: (data) => {
        state.body = data;
      },
      status: (code) => {
        state.status = code;
        return { json: (data) => { state.body = data; } };
      },
    },
  };
};

/* ------------------------------------------------------------------ */
/* Hồ sơ: mặc định ẩn, quyền sở hữu, tắt hiển thị                      */
/* ------------------------------------------------------------------ */

test("new candidate profiles are hidden by default and keep original salary currency", () => {
  const profile = new CandidateProfile({ userId: USER_ID });
  assert.equal(profile.isDiscoverable, false);
  assert.equal(profile.expectedSalaryCurrency, "USD");
  assert.ok(new CandidateProfile({ expectedSalaryCurrency: "RUB" }).validateSync() === undefined);
  assert.ok(new CandidateProfile({ expectedSalaryCurrency: "INVALID" }).validateSync());
});

test("enabling discoverability requires the minimum fields", () => {
  assert.ok(getMissingProfileFields({}).includes("headline"));
  const missing = getMissingProfileFields({ headline: "Frontend dev" });
  assert.ok(missing.includes("technologies"));
  assert.deepEqual(
    getMissingProfileFields({
      headline: "Frontend dev",
      technologies: ["React"],
      position: "junior",
      workingForm: "remote",
      yearsExperience: 2,
    }),
    []
  );
});

test("profile save always uses the session userId and ignores forged ownership fields", async (t) => {
  const record = {
    _id: PROFILE_ID,
    userId: USER_ID,
    headline: "Frontend dev",
    technologies: ["React"],
    position: "junior",
    workingForm: "remote",
    yearsExperience: 2,
    isDiscoverable: true,
    expectedSalaryCurrency: "RUB",
  };

  t.mock.method(CandidateProfile, "findOne", () => chain(null));
  let updateArgs;
  t.mock.method(CandidateProfile, "findOneAndUpdate", (filter, update) => {
    updateArgs = { filter, update };
    return chain(record);
  });
  t.mock.method(AccountUser, "findOne", () => chain({ _id: USER_ID, fullName: "Nguyễn Văn A", avatar: "" }));

  const { state, res } = capture();
  await patchProfile(
    {
      account: { id: USER_ID },
      body: {
        headline: "Frontend dev",
        technologies: ["React", "react"],
        position: "junior",
        workingForm: "remote",
        yearsExperience: 2,
        expectedSalaryCurrency: "RUB",
        isDiscoverable: true,
        userId: OTHER_COMPANY_ID,
      },
    },
    res
  );

  assert.equal(state.body.code, "success");
  assert.equal(updateArgs.filter.userId, USER_ID);
  assert.equal(updateArgs.update.$set.userId, undefined);
  assert.equal(updateArgs.update.$set.companyId, undefined);
  assert.deepEqual(updateArgs.update.$set.technologies, ["React"]);
  assert.equal(updateArgs.update.$set.expectedSalaryCurrency, "RUB");
  assert.equal(state.body.profile.email, undefined);
  assert.equal(state.body.profile.phone, undefined);
});

test("turning discovery off takes effect immediately and does not require full data", async (t) => {
  const record = { _id: PROFILE_ID, userId: USER_ID, isDiscoverable: false };
  t.mock.method(CandidateProfile, "findOne", () => chain({ _id: PROFILE_ID, userId: USER_ID, isDiscoverable: true }));
  let updateArgs;
  t.mock.method(CandidateProfile, "findOneAndUpdate", (filter, update) => {
    updateArgs = { filter, update };
    return chain(record);
  });
  t.mock.method(AccountUser, "findOne", () => chain(null));

  const { state, res } = capture();
  await patchProfile({ account: { id: USER_ID }, body: { isDiscoverable: false } }, res);

  assert.equal(state.body.code, "success");
  assert.equal(updateArgs.filter.userId, USER_ID);
  assert.equal(updateArgs.update.$set.isDiscoverable, false);
});

test("enabling discovery on an incomplete profile is rejected without writing", async (t) => {
  t.mock.method(CandidateProfile, "findOne", () => chain(null));
  let wrote = false;
  t.mock.method(CandidateProfile, "findOneAndUpdate", () => {
    wrote = true;
    return chain({});
  });

  const { state, res } = capture();
  await patchProfile({ account: { id: USER_ID }, body: { isDiscoverable: true } }, res);

  assert.equal(state.body.code, "error");
  assert.ok(Array.isArray(state.body.missingFields));
  assert.equal(wrote, false);
});

/* ------------------------------------------------------------------ */
/* Tìm kiếm & quyền riêng tư                                           */
/* ------------------------------------------------------------------ */

test("candidate search only queries discoverable profiles and batches account lookups", async (t) => {
  const profile = {
    _id: PROFILE_ID,
    userId: USER_ID,
    headline: "Backend dev",
    summary: "Node.js",
    technologies: ["Node.js"],
    position: "middle",
    workingForm: "remote",
    yearsExperience: 3,
    city: CITY_ID,
    isDiscoverable: true,
  };

  let filterSeen;
  let accountProjection;
  t.mock.method(CandidateProfile, "countDocuments", async () => 1);
  t.mock.method(CandidateProfile, "find", (filter) => {
    filterSeen = filter;
    return chain([profile]);
  });
  t.mock.method(AccountUser, "find", (_filter, projection) => {
    accountProjection = projection;
    return chain([{ _id: USER_ID, fullName: "Trần Thị B", avatar: "b.png", email: "b@x.com", phone: "0900" }]);
  });
  t.mock.method(City, "find", () => chain([{ _id: CITY_ID, name: "Hà Nội" }]));

  const { state, res } = capture();
  await searchCandidates({ validatedQuery: { page: 1, limitItems: 9 } }, res);

  assert.equal(state.body.code, "success");
  assert.equal(filterSeen.isDiscoverable, true);
  assert.equal(filterSeen._id, undefined);
  assert.deepEqual(accountProjection, { fullName: 1, avatar: 1 });
  const [candidate] = state.body.candidates;
  assert.equal(candidate.displayName, "Trần Thị B");
  assert.equal(candidate.cityName, "Hà Nội");
  /* DTO công khai không được chứa liên hệ/xác thực. */
  for (const key of ["email", "phone", "password", "tokenVersion", "fileCV"]) {
    assert.equal(key in candidate, false);
  }
});

test("hidden profiles cannot be read through direct candidate detail", async (t) => {
  t.mock.method(CandidateProfile, "findOne", () => chain(null));

  const { state, res } = capture();
  await candidateDetail({ params: { id: PROFILE_ID }, account: { id: COMPANY_ID } }, res);

  assert.equal(state.body.code, "error");
  assert.match(state.body.message, /ẩn|Không tìm thấy/);
});

test("candidate detail returns public data only and never contact fields", async (t) => {
  t.mock.method(CandidateProfile, "findOne", () =>
    chain({
      _id: PROFILE_ID,
      userId: USER_ID,
      headline: "Backend dev",
      technologies: ["Node.js"],
      position: "middle",
      workingForm: "remote",
      yearsExperience: 3,
      isDiscoverable: true,
    })
  );
  t.mock.method(AccountUser, "findOne", () => chain({ _id: USER_ID, fullName: "Trần Thị B", avatar: "" }));
  t.mock.method(RecruitmentInvitation, "findOne", () => chain(null));

  const { state, res } = capture();
  await candidateDetail({ params: { id: PROFILE_ID }, account: { id: COMPANY_ID } }, res);

  assert.equal(state.body.code, "success");
  assert.equal(state.body.candidate.displayName, "Trần Thị B");
  assert.equal("email" in state.body.candidate, false);
  assert.equal("phone" in state.body.candidate, false);
  assert.equal(state.body.pendingInvitation, null);
});

/* ------------------------------------------------------------------ */
/* Chuẩn hoá kỹ năng & đề xuất                                         */
/* ------------------------------------------------------------------ */

test("skills are normalized, deduplicated and never conflated", () => {
  assert.equal(normalizeSkill("  React   JS "), "react js");
  assert.deepEqual(dedupeSkills(["React", " react ", "Node.js", "REACT"]), ["React", "Node.js"]);
  /* "React" và "ReactJS" là hai công nghệ khác nhau. */
  assert.deepEqual(findMatchedSkills(["React", "Node.js"], ["ReactJS", "Node.js"]), ["Node.js"]);
});

test("recommendation reasons are generated from real matches only", () => {
  const reason = buildCandidateRecommendationReason({
    matchedSkills: ["React", "Node.js", "MongoDB"],
  });
  assert.match(reason, /Trùng 3 kỹ năng/);
  assert.match(reason, /React/);
  assert.doesNotMatch(reason, /\d+%/);
});

test("DTO omits authentication and contact fields even for legacy documents", () => {
  const dto = toCandidateProfileDto({
    profile: {
      _id: PROFILE_ID,
      userId: USER_ID,
      headline: "Dev",
      email: "leak@example.com",
      phone: "0900000000",
      password: "hash",
      tokenVersion: 9,
      fileCV: "cv.pdf",
      technologies: ["React"],
      isDiscoverable: true,
    },
    account: { fullName: "Ứng viên", avatar: "", email: "leak@example.com", password: "hash" },
  });
  assert.deepEqual(Object.keys(dto).sort(), [
    "avatar",
    "city",
    "cityName",
    "displayName",
    "expectedSalaryCurrency",
    "expectedSalaryMax",
    "expectedSalaryMin",
    "headline",
    "id",
    "isDiscoverable",
    "position",
    "summary",
    "technologies",
    "updatedAt",
    "workingForm",
    "yearsExperience",
  ]);
});


/* ------------------------------------------------------------------ */
/* Lời mời ứng tuyển                                                    */
/* ------------------------------------------------------------------ */

test("invitations cannot target hidden profiles, foreign jobs or duplicates", async (t) => {
  let profileFound = null;
  let jobFound = null;
  let created = 0;
  let createImpl = async () => {
    created += 1;
    return { _id: PROFILE_ID, status: "pending" };
  };

  t.mock.method(CandidateProfile, "findOne", () => chain(profileFound));
  t.mock.method(Job, "findOne", () => chain(jobFound));
  t.mock.method(RecruitmentInvitation, "create", (...args) => createImpl(...args));

  /* 1. Hồ sơ đang ẩn */
  let result = capture();
  await createInvitation(
    { account: { id: COMPANY_ID }, body: { candidateId: PROFILE_ID, jobId: JOB_ID } },
    result.res
  );
  assert.equal(result.state.body.code, "error");

  /* 2. Job của công ty khác */
  profileFound = { _id: PROFILE_ID, userId: USER_ID };
  result = capture();
  await createInvitation(
    { account: { id: COMPANY_ID }, body: { candidateId: PROFILE_ID, jobId: JOB_ID } },
    result.res
  );
  assert.equal(result.state.body.code, "error");
  assert.equal(created, 0);

  /* 3. Trùng lời mời do unique index */
  jobFound = { _id: JOB_ID };
  createImpl = async () => {
    const error = new Error("duplicate");
    error.code = 11000;
    throw error;
  };
  result = capture();
  await createInvitation(
    { account: { id: COMPANY_ID }, body: { candidateId: PROFILE_ID, jobId: JOB_ID } },
    result.res
  );
  assert.equal(result.state.body.code, "error");
  assert.match(result.state.body.message, /đã gửi/);
});

test("a valid invitation stores session companyId and the profile owner", async (t) => {
  t.mock.method(CandidateProfile, "findOne", () => chain({ _id: PROFILE_ID, userId: USER_ID }));
  t.mock.method(Job, "findOne", () => chain({ _id: JOB_ID }));
  let saved;
  t.mock.method(RecruitmentInvitation, "create", async (doc) => {
    saved = doc;
    return { _id: PROFILE_ID, status: "pending", createdAt: new Date() };
  });

  const { state, res } = capture();
  await createInvitation(
    {
      account: { id: COMPANY_ID },
      body: {
        candidateId: PROFILE_ID,
        jobId: JOB_ID,
        message: "Chúng tôi thấy hồ sơ của bạn phù hợp.",
        companyId: OTHER_COMPANY_ID,
        userId: OTHER_COMPANY_ID,
      },
    },
    res
  );

  assert.equal(state.body.code, "success");
  assert.equal(saved.companyId, COMPANY_ID);
  assert.equal(saved.userId, USER_ID);
  assert.equal(saved.jobId, JOB_ID);
});

test("candidate response is restricted to own pending invitations (atomic filter)", async (t) => {
  let filterSeen;
  let updateSeen;
  t.mock.method(RecruitmentInvitation, "findOneAndUpdate", (filter, update) => {
    filterSeen = filter;
    updateSeen = update;
    return chain(null);
  });
  t.mock.method(RecruitmentInvitation, "exists", async () => true);

  const { state, res } = capture();
  await respondInvitation(
    { account: { id: USER_ID }, params: { id: PROFILE_ID }, body: { status: "accepted" } },
    res
  );

  assert.equal(state.body.code, "error");
  assert.equal(filterSeen.userId, USER_ID);
  assert.equal(filterSeen.status, "pending");
  assert.equal(updateSeen.$set.status, "accepted");
});

test("accepting an invitation updates only status/respondedAt and never creates a CV", async (t) => {
  let updateSeen;
  t.mock.method(RecruitmentInvitation, "findOneAndUpdate", (_filter, update) => {
    updateSeen = update;
    return chain({ _id: PROFILE_ID, status: "accepted", respondedAt: new Date() });
  });

  const { state, res } = capture();
  await respondInvitation(
    { account: { id: USER_ID }, params: { id: PROFILE_ID }, body: { status: "accepted" } },
    res
  );

  assert.equal(state.body.code, "success");
  assert.deepEqual(Object.keys(updateSeen.$set).sort(), ["respondedAt", "status"]);
  assert.equal("cvId" in state.body, false);
});

test("company can only withdraw its own pending invitation", async (t) => {
  let filterSeen;
  let updateResult = null;
  t.mock.method(RecruitmentInvitation, "findOneAndUpdate", (filter) => {
    filterSeen = filter;
    return chain(updateResult);
  });
  t.mock.method(RecruitmentInvitation, "exists", async () => false);

  const { state, res } = capture();
  await withdrawInvitation(
    { account: { id: OTHER_COMPANY_ID }, params: { id: PROFILE_ID } },
    res
  );

  assert.equal(state.body.code, "error");
  assert.equal(filterSeen.companyId, OTHER_COMPANY_ID);
  assert.equal(filterSeen.status, "pending");

  updateResult = { _id: PROFILE_ID, status: "withdrawn" };
  const success = capture();
  await withdrawInvitation(
    { account: { id: COMPANY_ID }, params: { id: PROFILE_ID } },
    success.res
  );
  assert.equal(success.state.body.code, "success");
  assert.equal(success.state.body.invitation.status, "withdrawn");
});


/* ------------------------------------------------------------------ */
/* Đề xuất công ty cho ứng viên (nhóm theo công ty, không trùng)       */
/* ------------------------------------------------------------------ */

test("recommended companies group jobs by company without duplicates", async (t) => {
  const profile = {
    _id: PROFILE_ID,
    userId: USER_ID,
    technologies: ["React", "Node.js"],
    position: "middle",
    workingForm: "remote",
    yearsExperience: 3,
  };

  t.mock.method(CandidateProfile, "findOne", () => chain(profile));
  t.mock.method(
    Job,
    "find",
    () =>
      chain([
        {
          _id: oid("11"),
          companyId: COMPANY_ID,
          title: "Frontend React",
          technologies: ["React"],
          position: "middle",
          workingForm: "remote",
        },
        {
          _id: oid("12"),
          companyId: COMPANY_ID,
          title: "Fullstack Node.js",
          technologies: ["Node.js"],
          position: "middle",
          workingForm: "office",
        },
        {
          _id: oid("13"),
          companyId: OTHER_COMPANY_ID,
          title: "React Native",
          technologies: ["React"],
          position: "junior",
          workingForm: "remote",
        },
      ])
  );
  t.mock.method(AccountCompany, "find", () =>
    chain([
      { _id: COMPANY_ID, companyName: "Công ty A", logo: "", city: CITY_ID },
      { _id: OTHER_COMPANY_ID, companyName: "Công ty B", logo: "", city: "" },
    ])
  );
  t.mock.method(City, "find", () => chain([{ _id: CITY_ID, name: "Hà Nội" }]));
  t.mock.method(Job, "aggregate", async () => [
    { _id: COMPANY_ID, total: 2 },
    { _id: OTHER_COMPANY_ID, total: 1 },
  ]);

  const { state, res } = capture();
  await recommendedCompanies(
    { account: { id: USER_ID }, validatedQuery: { page: 1, limitItems: 6 } },
    res
  );

  assert.equal(state.body.code, "success");
  assert.equal(state.body.companies.length, 2);
  const ids = state.body.companies.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  const companyA = state.body.companies.find((item) => item.id === COMPANY_ID);
  assert.equal(companyA.matchedJobCount, 2);
  assert.match(companyA.reason, /Có 2 vị trí/);
  assert.ok(companyA.matchedSkills.includes("React"));
  assert.ok(companyA.matchedSkills.includes("Node.js"));
});

