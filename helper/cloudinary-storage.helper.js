import { pipeline } from "node:stream";

/** Multer's storage interface backed by the maintained Cloudinary SDK. */
export const createCloudinaryStorage = (cloudinary) => ({
  _handleFile(req, file, callback) {
    let completed = false;
    const finish = (error, info) => {
      if (completed) return;
      completed = true;
      callback(error, info);
    };
    try {
      const upload = cloudinary.uploader.upload_stream({
        resource_type: "auto",
        folder: "itjobs",
        allowed_formats: ["jpg", "jpeg", "png", "webp", "gif", "pdf", "doc", "docx"],
      }, (error, result) => {
        if (error) return finish(error);
        if (!result?.secure_url || !result.public_id) {
          return finish(new Error("Dịch vụ lưu trữ không trả về file hợp lệ!"));
        }
        finish(null, {
          path: result.secure_url,
          filename: result.public_id,
          size: result.bytes,
          resourceType: result.resource_type,
        });
      });
      pipeline(file.stream, upload, (error) => { if (error) finish(error); });
    } catch (error) {
      finish(error);
    }
  },

  _removeFile(req, file, callback) {
    cloudinary.uploader.destroy(file.filename, {
      resource_type: file.resourceType || "image",
      invalidate: true,
    }, callback);
  },
});
