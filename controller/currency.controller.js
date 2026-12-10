import { getExchangeRates } from "../helper/exchange-rate.helper.js";

export const rates = async (req, res) => {
  try {
    const snapshot = await getExchangeRates();
    res.set("Cache-Control", "public, max-age=300");
    res.json({ code: "success", ...snapshot });
  } catch {
    res.set("Cache-Control", "no-store");
    res.status(503).json({ code: "error", message: "Chưa lấy được tỷ giá. Vui lòng thử lại sau." });
  }
};
