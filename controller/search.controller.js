import AccountCompany from "../model/account-company.model.js";
import City from "../model/city.model.js";
import Job from "../model/job.model.js";
import { sanitizePlainText } from "../helper/sanitize.helper.js";
import { isJobBoosted } from "../helper/job.helper.js";
import mongoose from "mongoose";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

// Escape ký tự đặc biệt của Regex để chống ReDoS / Regex Injection
const escapeRegex = (text) => `${text}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const search = async (req, res) => {
  const dataFinal = [];
  let totalPage = 0;
  let totalRecord = 0;

  /* The query object is never empty in practice (Next sends at least `page`), but
     the old guard meant a bare `/search` returned an empty list even though the
     database was full. Building the filter unconditionally and letting an empty
     filter match everything is both simpler and correct. */
  {
    const now = new Date();
    const find = {
      // Ẩn tin đã gỡ và tin đã hết hạn đăng; tin cũ không có các field này vẫn hiện.
      status: { $ne: "removed" },
      $and: [{ $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }],
    };

    // language
    if (req.query.language) {
      find.technologies = req.query.language;
    }

    // City
    if (req.query.city) {
      const city = await City.findOne({
        name: req.query.city,
      });

      if (city && isValidId(city.id)) {
        const listAccountCompanyInCity = await AccountCompany.find({
          city: city.id,
        });

        const listIdAccountCompany = listAccountCompanyInCity.map(
          (item) => item.id
        );

        find.companyId = { $in: listIdAccountCompany };
      }
    }

    // company
    if (req.query.company) {
      const accountCompany = await AccountCompany.findOne({
        companyName: req.query.company,
      });

      /* Combine with a city filter instead of overwriting it. The old assignment
         replaced `find.companyId` wholesale, so filtering by city *and* company
         silently dropped the city condition. */
      const companyId = accountCompany?.id;
      if (find.companyId?.$in) {
        find.companyId = companyId
          ? { $in: find.companyId.$in.filter((id) => `${id}` === `${companyId}`) }
          : { $in: find.companyId.$in };
      } else if (companyId) {
        // Chỉ gán khi tìm thấy company, tránh truyền undefined vào query _id
        find.companyId = companyId;
      }
    }

    // keyword
    if (req.query.keyword) {
      /* Làm sạch trước khi escape regex: sanitize bỏ thẻ HTML (chống reflected
         XSS), escapeRegex vô hiệu hoá ký tự regex (chống ReDoS/Regex Injection). */
      const keyword = sanitizePlainText(req.query.keyword, 100);
      const keywordRegex = new RegExp(escapeRegex(keyword), "i");
      find["$or"] = [
        { title: keywordRegex },
        { technologies: keywordRegex },
      ];
    }

    // position
    if (req.query.position) {
      find.position = req.query.position;
    }

    // workingForm
    if (req.query.workingForm) {
      find.workingForm = req.query.workingForm;
    }

    // pagination
    /* Read the page size from the query. It used to be hard-coded to 3, so the
       home page asking for 6 featured jobs could only ever receive 3. */
    let limitItems = 6;
    if (req.query.limitItems) {
      const requested = parseInt(`${req.query.limitItems}`, 10);
      if (Number.isFinite(requested) && requested > 0 && requested <= 50) {
        limitItems = requested;
      }
    }
    let page = 1;
    if (req.query.page) {
      const currentPage = parseInt(`${req.query.page}`);
      if (currentPage && currentPage > 0) page = currentPage;
      else page = 1;
    }

    totalRecord = await Job.countDocuments(find);
    totalPage = Math.ceil(totalRecord / limitItems);

    if (page > totalPage && totalPage !== 0) {
      page = totalPage;
    }
    const skip = (page - 1) * limitItems;

    /* Xếp hạng công khai (áp dụng cho home, /search, trang công ty):
         1. Tin đang đẩy TOP (boostUntil > now) lên trước.
         2. Trong nhóm đang đẩy: boostStartedAt mới hơn đứng trước.
         3. Còn lại: createdAt mới hơn đứng trước.
       Dùng aggregation để sắp xếp + phân trang đúng trên toàn bộ dữ liệu. */
    const boostedExpr = { $gt: [{ $ifNull: ["$boostUntil", new Date(0)] }, now] };
    const jobs = await Job.aggregate([
      { $match: find },
      {
        $addFields: {
          _isBoosted: { $cond: [boostedExpr, 1, 0] },
          _boostSort: {
            $cond: [boostedExpr, { $ifNull: ["$boostStartedAt", "$createdAt"] }, null],
          },
        },
      },
      { $sort: { _isBoosted: -1, _boostSort: -1, createdAt: -1, _id: -1 } },
      { $skip: skip },
      { $limit: limitItems },
    ]);

    for (const item of jobs) {
      const boosted = isJobBoosted(item, now);
      const itemFinal = {
        id: `${item._id}`,
        companyLogo: "",
        title: sanitizePlainText(item.title, 200),
        companyName: "",
        salaryMin: item.salaryMin,
        salaryMax: item.salaryMax,
        currency: item.currency || "USD",
        position: sanitizePlainText(item.position, 100),
        workingForm: sanitizePlainText(item.workingForm, 100),
        companyCity: "",
        technologies: (item.technologies || []).map((tech) =>
          sanitizePlainText(tech, 50)
        ),
        boosted,
        boostUntil: boosted ? item.boostUntil : null,
      };

      if (isValidId(item.companyId)) {
        const companyInfo = await AccountCompany.findOne({
          _id: item.companyId,
        });

        if (companyInfo) {
          itemFinal.companyLogo = companyInfo.logo || "";
          itemFinal.companyName = sanitizePlainText(
            companyInfo.companyName,
            200
          );

          if (isValidId(companyInfo.city)) {
            const citys = await City.findOne({
              _id: companyInfo.city,
            });
            itemFinal.companyCity = citys?.name || "";
          }
        }
      }

      dataFinal.push(itemFinal);
    }
  }

  res.json({
    code: "success",
    message: "Thành công!",
    jobs: dataFinal,
    totalPage: totalPage,
    totalRecord: totalRecord,
  });
};
