import express from "express";
import {
    getMyNotifications,
    markNotificationRead,
    markAllNotificationsRead,
    submitContactMessage,
    getChatThread,
    sendChatMessage,
} from "../controllers/notificationController.js";
import { getPublicSellerProfile } from "../controllers/authController.js";
import { protect } from "../middleware/authMiddleware.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";

const contactLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 15, keyPrefix: "contact" });

const router = express.Router();

router.get("/notifications", protect, getMyNotifications);
router.patch("/notifications/read-all", protect, markAllNotificationsRead);
router.patch("/notifications/:id/read", protect, markNotificationRead);

router.get("/messages/:userId", protect, getChatThread);
router.post("/messages/:userId", protect, sendChatMessage);

router.post("/contact", contactLimiter, submitContactMessage);
router.get("/users/:id", getPublicSellerProfile);

export default router;
