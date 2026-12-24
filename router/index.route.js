import { Router } from "express";
import userRoutes from "./user.route.js";
import authRoutes from "./auth.route.js";
import companyRoutes from "./company.route.js";
import cityRoutes from "./city.route.js";
import searchRoutes from "./search.route.js";
import jobRoutes from "./job.route.js";
import currencyRoutes from "./currency.route.js";
import walletRoutes from "./wallet.route.js";
import adminRoutes from "./admin.route.js";

const router = Router();

router.use("/admin", adminRoutes);
router.use("/user", userRoutes);
router.use("/auth", authRoutes);
// Ví credit nhà tuyển dụng: đặt trước /company để không bị router công ty nuốt route.
router.use("/company/wallet", walletRoutes);
router.use("/company", companyRoutes);
router.use("/city", cityRoutes);
router.use("/search", searchRoutes);
router.use("/job", jobRoutes);
router.use("/currency", currencyRoutes);

export default router;
