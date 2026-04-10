import express from "express";
import multer from "multer";
import {
    createAd,
    getAds,
    getAdById,
    deleteAd,
    getMyAds,
    updateAd
} from "../controllers/adController.js";
import { protect } from "../middleware/authMiddleware.js";

const router = express.Router();

// ✅ Multer setup
const storage = multer.diskStorage({
    destination: "uploads/",
    filename: (req, file, cb) => {
        cb(null, Date.now() + "-" + file.originalname);
    },
});

const upload = multer({ storage });

// ✅ Routes
router.get("/", getAds);
router.get("/my-ads", protect, getMyAds);
router.get("/:id", getAdById);
router.put("/:id", protect, updateAd);

// ✅ SINGLE clean POST route
router.post("/", protect, upload.array("images", 5), createAd);

router.delete("/:id", protect, deleteAd);

export default router;