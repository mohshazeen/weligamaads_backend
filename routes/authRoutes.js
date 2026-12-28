import express from "express";
import {
    sendOtp,
    verifyOtp,
    registerUser,
    loginUser,
    resetPassword,
    getProfile,
    updateProfile,
} from "../controllers/authController.js";
import { protect } from "../middleware/authMiddleware.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";

const otpLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 15, keyPrefix: "auth_otp" });
const authLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 40, keyPrefix: "auth_login" });

const router = express.Router();

router.post("/send-otp", otpLimiter, sendOtp);
router.post("/verify-otp", authLimiter, verifyOtp);
router.post("/register", authLimiter, registerUser);
router.post("/login", authLimiter, loginUser);
router.post("/reset-password", authLimiter, resetPassword);
router.get("/profile", protect, getProfile);
router.put("/update-profile", protect, updateProfile);

export default router;
