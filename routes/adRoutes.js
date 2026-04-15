import express from "express";
import {
    createAd,
    getAds,
    getAdById,
    deleteAd,
    getMyAds,
    updateAd,
    getAdsByUser
} from "../controllers/adController.js";
import { protect } from "../middleware/authMiddleware.js";

// ✅ Cloudinary upload middleware
import upload from "../middleware/upload.js";

const router = express.Router();

// ✅ Routes
router.get("/", getAds);
router.get("/my-ads", protect, getMyAds);
router.get("/:id", getAdById);
router.get("/user/:userId", getAdsByUser);

// 🔥 Upload images (Cloudinary)
router.post("/", protect, upload.array("images", 5), createAd);
router.put("/:id", protect, upload.array("images", 5), updateAd);

router.delete("/:id", protect, deleteAd);

export default router;