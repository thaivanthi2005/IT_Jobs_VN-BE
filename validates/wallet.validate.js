import Joi from "joi";
import { TOPUP_PACKS } from "../config/credits.js";

const TOPUP_PACK_IDS = TOPUP_PACKS.map((pack) => pack.id);

export const topupCreate = (req, res, next) => {
  const schema = Joi.object({
    packId: Joi.string()
      .valid(...TOPUP_PACK_IDS)
      .required()
      .messages({
        "any.only": "Gói nạp credit không hợp lệ!",
        "any.required": "Vui lòng chọn gói nạp credit!",
        "string.empty": "Vui lòng chọn gói nạp credit!",
      }),
  });

  const { error, value } = schema.validate(req.body || {}, {
    abortEarly: true,
    stripUnknown: true,
    convert: true,
  });

  if (error) {
    res.json({ code: "error", message: error.details[0].message });
    return;
  }

  req.body = value;
  next();
};
