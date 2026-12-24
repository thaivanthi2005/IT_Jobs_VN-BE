import Job from "../model/job.model.js";
import AccountCompany from "../model/account-company.model.js";
import CV from "../model/cv.model.js";
import {
  sanitizePlainText,
  sanitizeRichText,
} from "../helper/sanitize.helper.js";
import { isJobBoosted, publicJobFilter } from "../helper/job.helper.js";
import { createNotification } from "../service/credit.service.js";
import { queueNewCvEmail } from "../service/email.service.js";
import mongoose from "mongoose";

// Kiểm tra ObjectId hợp lệ trước khi query để tránh Mongoose CastError (500)
const isValidId = (id) => !!id && mongoose.Types.ObjectId.isValid(`${id}`);

export const detail = async (req, res) => {
  try {
    const id = req.params.id;

    if (!isValidId(id)) {
      res.json({
        code: "error",
        message: "Id không hợp lệ!",
      });
      return;
    }

    const now = new Date();
    // Tin đã gỡ / hết hạn coi như không tồn tại với công khai.
    const record = await Job.findOne({
      _id: id,
      ...publicJobFilter(now),
    });

    if (!record) {
      res.json({
        code: "error",
        message: "Công việc không tồn tại hoặc đã bị gỡ!",
      });
      return;
    }

    const jobDetail = {
      id: record.id,
      title: sanitizePlainText(record.title, 200),
      boosted: isJobBoosted(record, now),
      boostUntil: isJobBoosted(record, now) ? record.boostUntil : null,
      companyName: "",
      salaryMin: record.salaryMin,
      salaryMax: record.salaryMax,
      currency: record.currency || "USD",
      images: record.images,
      position: sanitizePlainText(record.position, 100),
      workingForm: sanitizePlainText(record.workingForm, 100),
      companyAddress: "",
      technologies: (record.technologies || []).map((tech) =>
        sanitizePlainText(tech, 50)
      ),
      description: sanitizeRichText(record.description),
      companyLogo: "",
      companyId: record.companyId,
      companyModel: "",
      companyEmployees: "",
      companyWorkingTime: "",
      companyWorkOvertime: "",
    };

    const companyInfo = isValidId(record.companyId)
      ? await AccountCompany.findOne({
          _id: record.companyId,
        })
      : null;

    if (companyInfo) {
      jobDetail.companyName = sanitizePlainText(companyInfo.companyName, 200);
      jobDetail.companyAddress = sanitizePlainText(companyInfo.address, 500);
      jobDetail.companyLogo = `${companyInfo.logo || ""}`;
      jobDetail.companyModel = sanitizePlainText(companyInfo.companyModel, 100);
      jobDetail.companyEmployees = sanitizePlainText(
        companyInfo.companyEmployees,
        100
      );
      jobDetail.companyWorkingTime = sanitizePlainText(
        companyInfo.workingTime,
        100
      );
      jobDetail.companyWorkOvertime = sanitizePlainText(
        companyInfo.workOvertime,
        100
      );
    }

    res.json({
      code: "success",
      message: "Thành công!",
      jobDetail: jobDetail,
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Id không hợp lệ!",
    });
  }
};

export const applyPost = async (req, res) => {
  try {
    // Chỉ lưu các trường cần thiết, tránh client gửi kèm field lạ (vd: status, viewed)
    const dataCV = {
      jobId: req.body.jobId,
      fullName: sanitizePlainText(req.body.fullName, 100),
      email: sanitizePlainText(req.body.email, 200),
      phone: sanitizePlainText(req.body.phone, 30),
      fileCV: req.file ? req.file.path : "",
    };

    if (!isValidId(dataCV.jobId)) {
      res.json({
        code: "error",
        message: "Không tìm thấy công việc này!",
      });
      return;
    }

    // Không cho ứng tuyển tin đã gỡ / hết hạn.
    const existJob = await Job.findOne({ _id: dataCV.jobId, ...publicJobFilter(new Date()) });
    if (!existJob) {
      res.json({
        code: "error",
        message: "Không tìm thấy công việc này!",
      });
      return;
    }

    const newRecord = new CV(dataCV);
    await newRecord.save();

    // Thông báo cho nhà tuyển dụng (in-app + email); lỗi gửi mail không làm hỏng việc ứng tuyển.
    if (existJob.companyId) {
      const candidateName = sanitizePlainText(newRecord.fullName, 100) || "Ứng viên";
      const jobTitle = sanitizePlainText(existJob.title, 200) || "tin tuyển dụng";
      await createNotification({
        companyId: existJob.companyId,
        type: "new_cv",
        title: "Có CV mới",
        message: `${candidateName} vừa ứng tuyển vào tin "${jobTitle}".`,
        jobId: `${existJob._id}`,
        meta: { cvId: `${newRecord._id}`, candidateName },
      });
      queueNewCvEmail({
        companyId: existJob.companyId,
        jobId: `${existJob._id}`,
        cv: {
          _id: `${newRecord._id}`,
          fullName: candidateName,
          email: sanitizePlainText(newRecord.email, 200),
          phone: sanitizePlainText(newRecord.phone, 30),
          createdAt: newRecord.createdAt || new Date(),
        },
      }).catch(() => undefined);
    }

    res.json({
      code: "success",
      message: "Đã gửi CV thành công!",
    });
  } catch (error) {
    console.error(error);
    res.json({
      code: "error",
      message: "Không thể gửi CV. Vui lòng thử lại!",
    });
  }
};
