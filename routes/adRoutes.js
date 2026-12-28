import express from "express";
import {
    createAd,
    getAds,
    getAdById,
    getAdViews,
    incrementAdView,
    getRelatedAds,
    deleteAd,
    getMyAds,
    updateAd,
    submitAdForReview,
    getAdsByUser,
    reportAd,
} from "../controllers/adController.js";
import { protect, optionalProtect } from "../middleware/authMiddleware.js";
import upload from "../middleware/upload.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";

const reportLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 20, keyPrefix: "ad_report" });
const viewLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 90, keyPrefix: "ad_view" });
const adWriteLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 25, keyPrefix: "ad_write" });

const router = express.Router();

router.get("/", getAds);
router.get("/my-ads", protect, getMyAds);
router.get("/user/:userId", getAdsByUser);
router.get("/:id/related", getRelatedAds);
router.get("/:id/views", getAdViews);
router.post("/:id/view", viewLimiter, incrementAdView);
router.get("/:id", optionalProtect, getAdById);

router.post("/", protect, adWriteLimiter, upload.array("images", 5), createAd);
router.put("/:id", protect, adWriteLimiter, upload.array("images", 5), updateAd);
router.patch("/:id/submit", protect, submitAdForReview);
router.post("/:id/report", reportLimiter, optionalProtect, reportAd);
router.delete("/:id", protect, deleteAd);

export default router;
