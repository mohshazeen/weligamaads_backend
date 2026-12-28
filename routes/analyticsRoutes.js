import express from "express";
import {
    getOverview,
    getUserAnalytics,
    getAdAnalytics,
    getCategoryAnalytics,
    getMapAds,
    getActivityLogs,
} from "../controllers/analyticsController.js";
import { adminProtect, requirePermission } from "../middleware/adminMiddleware.js";
import { PERMISSIONS } from "../config/permissions.js";

const router = express.Router();

router.use(adminProtect, requirePermission(PERMISSIONS.ACCESS_ANALYTICS));

router.get("/overview", getOverview);
router.get("/users", getUserAnalytics);
router.get("/ads", getAdAnalytics);
router.get("/categories", getCategoryAnalytics);
router.get("/map-ads", getMapAds);
router.get("/activity", getActivityLogs);

export default router;
