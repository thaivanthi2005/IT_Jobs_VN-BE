import { Router } from "express";
import { rates } from "../controller/currency.controller.js";

const router = Router();
router.get("/rates", rates);

export default router;
