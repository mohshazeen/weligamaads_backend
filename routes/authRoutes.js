import express from "express";
import {
    sendOTP,
    verifyOTP,
    registerUser,
    loginUser,
    resetPassword,
    getProfile,
    updateProfile,
} from "../controllers/authController.js";
import { protect } from "../middleware/authMiddleware.js";

// ✅ ADD THIS

const router = express.Router();

router.post("/send-otp", sendOTP);
router.post("/verify-otp", verifyOTP);
router.post("/register", registerUser);
router.post("/login", loginUser);
router.post("/reset-password", resetPassword);
router.get("/profile", protect, getProfile);
router.put("/update-profile", protect, updateProfile);
export default router;