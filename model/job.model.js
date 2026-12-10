import mongoose from "mongoose";
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from "../config/currency.js";

const schema = new mongoose.Schema(
  {
    companyId: String,
    title: String,
    salaryMin: Number,
    salaryMax: Number,
    currency: { type: String, enum: SUPPORTED_CURRENCIES, default: DEFAULT_CURRENCY },
    position: String,
    workingForm: String,
    technologies: Array,
    description: String,
    images: Array,
  },
  {
    timestamps: true,
  }
);

const Job = mongoose.model("Job", schema, "jobs");

export default Job;
