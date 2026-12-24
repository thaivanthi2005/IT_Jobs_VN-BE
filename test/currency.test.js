import assert from "node:assert/strict";
import { test } from "node:test";
import { createExchangeRateService } from "../helper/exchange-rate.helper.js";
import { jobPost } from "../validates/job.validate.js";
import Job from "../model/job.model.js";
import CreditWallet from "../model/credit-wallet.model.js";
import CreditTransaction from "../model/credit-transaction.model.js";
import { jobCreate, editJob, editJobPatch } from "../controller/company.controller.js";

const DAY = 86_400_000;
const start = Date.parse("2026-12-10T01:00:00Z");
const payload = () => ({
  result: "success", base_code: "USD",
  rates: { USD: 1, VND: 25000, RUB: 100, EUR: 0.9, GBP: 0.8, JPY: 150, CNY: 7, KRW: 1300 },
  time_last_update_unix: start / 1000,
  time_next_update_unix: (start + DAY) / 1000,
});
const response = (data) => ({ ok: true, json: async () => data });

test("concurrent requests share a cached snapshot and refresh after the provider update time", async () => {
  let clock = start;
  let calls = 0;
  const getRates = createExchangeRateService({ now: () => clock, fetchImpl: async () => {
    calls += 1;
    return response(payload());
  } });
  const snapshots = await Promise.all([getRates(), getRates(), getRates()]);
  assert.equal(calls, 1);
  assert.equal(snapshots[0].rates.RUB, 100);
  assert.equal(snapshots[0].rates.VND, 25000);
  assert.equal(snapshots[0].stale, false);
  clock += 60_000;
  await getRates();
  assert.equal(calls, 1);
  clock += DAY;
  await getRates();
  assert.equal(calls, 2);
});

test("provider failure retains the last real snapshot, marks it stale and backs off", async () => {
  let clock = start;
  let calls = 0;
  const getRates = createExchangeRateService({ now: () => clock, fetchImpl: async () => {
    if (++calls > 1) throw new Error("offline");
    return response(payload());
  } });
  await getRates();
  clock += DAY;
  const stale = await getRates();
  assert.equal(stale.stale, true);
  assert.equal(stale.rates.VND, 25000);
  assert.equal(stale.updatedAt, new Date(start).toISOString());
  await getRates();
  assert.equal(calls, 2);
});

test("cold-start failure and invalid rates never produce invented conversion data", async () => {
  for (const data of [null, { ...payload(), rates: { ...payload().rates, RUB: 0 } }, { ...payload(), base_code: "RUB" }]) {
    let calls = 0;
    const getRates = createExchangeRateService({ now: () => start, fetchImpl: async () => {
      calls += 1;
      if (!data) throw new Error("offline");
      return response(data);
    } });
    await assert.rejects(getRates());
    await assert.rejects(getRates());
    assert.equal(calls, 1);
  }
});

const validBody = () => ({ title: "Developer RUB", salaryMin: "100000.25", salaryMax: "150000.75", currency: "RUB", position: "senior", workingForm: "office", technologies: "React", description: "" });
const validate = (body) => {
  const req = { body };
  let result;
  let passed = false;
  jobPost(req, { json: (data) => { result = data; } }, () => { passed = true; });
  return { req, result, passed };
};

test("job validation accepts RUB multipart amounts and rejects invalid or reversed salaries", () => {
  const valid = validate(validBody());
  assert.equal(valid.passed, true);
  assert.equal(valid.req.body.salaryMin, 100000.25);
  for (const patch of [{ currency: "INVALID" }, { salaryMin: "abc" }, { salaryMin: "-1" }, { salaryMax: "100" }, { salaryMax: "Infinity" }, { salaryMax: "9007199254740992" }]) {
    const invalid = validate({ ...validBody(), ...patch });
    assert.equal(invalid.passed, false);
    assert.equal(invalid.result.code, "error");
  }
  assert.equal(validate({ ...validBody(), salaryMin: "", salaryMax: "" }).passed, true);
});

test("legacy jobs default to USD while source currencies are validated by the model", () => {
  assert.equal(new Job({ title: "Legacy" }).currency, "USD");
  assert.equal(new Job({ currency: "RUB" }).validateSync(), undefined);
  assert.ok(new Job({ currency: "INVALID" }).validateSync());
});

test("create stores the employer's original RUB amount without conversion", async (t) => {
  let saved;
  let postedTransaction;
  const companyId = "012345678901234567890123";
  t.mock.method(Job.prototype, "save", async function () { saved = this.toObject(); return this; });
  // Tạo tin giờ trừ 49 credit qua ví: mock lớp DB của ví/sổ cái cho unit test.
  t.mock.method(CreditTransaction, "findOne", () => ({ lean: async () => null }));
  t.mock.method(CreditWallet, "findOneAndUpdate", () => ({
    lean: async () => ({ companyId, balance: 51 }),
  }));
  t.mock.method(CreditTransaction, "create", async (doc) => {
    postedTransaction = doc;
    return { ...doc, toObject: () => doc };
  });
  let result;
  await jobCreate({ account: { id: companyId }, body: { ...validBody(), durationDays: "30" } }, { json: (data) => { result = data; } });
  assert.equal(result.code, "success");
  assert.equal(saved.currency, "RUB");
  assert.equal(saved.salaryMin, 100000.25);
  assert.equal(saved.salaryMax, 150000.75);
  assert.equal(saved.durationDays, 30);
  assert.equal(saved.postingCredits, 49);
  assert.ok(saved.expiresAt instanceof Date);
  assert.equal(postedTransaction.type, "job_post");
  assert.equal(postedTransaction.amount, 49);
  assert.equal(postedTransaction.direction, "out");
  assert.equal(result.balance, 51);
});

test("editing returns original money; an older client omitting currency preserves RUB", async (t) => {
  const id = "012345678901234567890123";
  const job = { id, currency: "RUB", salaryMin: 100000.25, salaryMax: 150000.75, technologies: [], images: [] };
  t.mock.method(Job, "findOne", async () => job);
  let result;
  await editJob({ params: { id }, account: { id } }, { json: (data) => { result = data; } });
  assert.equal(result.jobDetail.currency, "RUB");
  assert.equal(result.jobDetail.salaryMin, 100000.25);
  let update;
  t.mock.method(Job, "updateOne", async (filter, values) => { update = values; });
  const body = validBody();
  delete body.currency;
  await editJobPatch({ params: { id }, account: { id }, body }, { json: (data) => { result = data; } });
  assert.equal(result.code, "success");
  assert.equal(update.currency, "RUB");
  assert.equal(update.salaryMin, 100000.25);
});
