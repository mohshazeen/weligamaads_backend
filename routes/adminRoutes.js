import express from "express";
import {
    login,
    verifyLogin2FA,
    completeLogin2FASetup,
    forgotPassword,
    verifyResetOTP,
    resetPassword,
    logoutAll,
    getAdminProfile,
    updateAdminProfile,
    getAdmin2FAStatus,
    initAdmin2FASetup,
    verifyAdmin2FASetup,
    regenerateAdminBackupCodes,
    changeAdminPassword,
    getPermissionsMeta,
    getAdminStaff,
    createAdminStaff,
    updateAdminStaff,
    changeAdminStaffStatus,
    resetStaff2FA,
    deleteAdminStaff,
    getUsers,
    getUser,
    suspendUser,
    reactivateUser,
    deleteUser,
    getAds,
    getAd,
    createAdminAd,
    updateAdminAd,
    approveAd,
    publishAd,
    rejectAd,
    requestCorrection,
    suspendAd,
    reactivateAd,
    addModerationNote,
    bulkModerateAds,
    deleteAd,
    approveRevision,
    rejectRevision,
    getReports,
    resolveReport,
    getSettings,
    updateSettings,
    getContactMessages,
    deleteContactMessage,
} from "../controllers/adminController.js";
import { adminProtect, requirePermission, requireAnyPermission } from "../middleware/adminMiddleware.js";
import { PERMISSIONS } from "../config/permissions.js";
import upload from "../middleware/upload.js";
import { createRateLimiter } from "../middleware/rateLimiter.js";
import { invalidatePublicCache } from "../utils/publicCache.js";

const adminAuthLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30, keyPrefix: "admin_auth" });
const adminOtpLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 15, keyPrefix: "admin_otp" });

const router = express.Router();

// ========================================
// PUBLIC ADMIN AUTH
// ========================================
router.post("/login", adminAuthLimiter, login);
router.post("/2fa/verify-login", adminAuthLimiter, verifyLogin2FA);
router.post("/2fa/setup-login", adminAuthLimiter, completeLogin2FASetup);
router.post("/forgot-password", adminOtpLimiter, forgotPassword);
router.post("/verify-reset-otp", adminAuthLimiter, verifyResetOTP);
router.post("/reset-password", adminAuthLimiter, resetPassword);

// ========================================
// PROTECTED ADMIN ROUTES
// ========================================
router.use(adminProtect);
router.use((req, res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
        res.on("finish", () => {
            if (res.statusCode < 400) {
                invalidatePublicCache(["all"]);
            }
        });
    }
    next();
});

router.post("/logout-all", logoutAll);
router.get("/profile", getAdminProfile);
router.put("/profile", updateAdminProfile);
router.get("/2fa/status", getAdmin2FAStatus);
router.post("/2fa/setup/init", adminAuthLimiter, initAdmin2FASetup);
router.post("/2fa/setup/verify", adminAuthLimiter, verifyAdmin2FASetup);
router.post("/2fa/backup-codes/regenerate", adminAuthLimiter, regenerateAdminBackupCodes);
router.put("/change-password", changeAdminPassword);

// Permissions Metadata & Staff Roles Management
router.get("/permissions-meta", getPermissionsMeta);
router.get("/staff", requirePermission(PERMISSIONS.MANAGE_ADMINS), getAdminStaff);
router.post("/staff", requirePermission(PERMISSIONS.MANAGE_ADMINS), createAdminStaff);
router.put("/staff/:id", requirePermission(PERMISSIONS.MANAGE_ADMINS), updateAdminStaff);
router.patch("/staff/:id/status", requirePermission(PERMISSIONS.MANAGE_ADMINS), changeAdminStaffStatus);
router.post("/staff/:id/reset-2fa", requirePermission(PERMISSIONS.MANAGE_ADMINS), resetStaff2FA);
router.delete("/staff/:id", requirePermission(PERMISSIONS.MANAGE_ADMINS), deleteAdminStaff);

// User Management
router.get("/users", requirePermission(PERMISSIONS.MANAGE_USERS), getUsers);
router.get("/users/:id", requirePermission(PERMISSIONS.MANAGE_USERS), getUser);
router.patch("/users/:id/suspend", requirePermission(PERMISSIONS.MANAGE_USERS), suspendUser);
router.patch("/users/:id/reactivate", requirePermission(PERMISSIONS.MANAGE_USERS), reactivateUser);
router.delete("/users/:id", requirePermission(PERMISSIONS.MANAGE_USERS), deleteUser);

// Advertisements Moderation
router.get("/ads", requirePermission(PERMISSIONS.VIEW_ADS), getAds);
router.get("/ads/:id", requirePermission(PERMISSIONS.VIEW_ADS), getAd);
router.post("/ads", requirePermission(PERMISSIONS.CREATE_ADS), upload.array("images", 5), createAdminAd);
router.put("/ads/:id", requirePermission(PERMISSIONS.EDIT_ADS), upload.array("images", 5), updateAdminAd);
router.post("/ads/bulk-moderate", bulkModerateAds);
router.patch("/ads/:id/approve", requirePermission(PERMISSIONS.APPROVE_ADS), approveAd);
router.patch("/ads/:id/publish", requirePermission(PERMISSIONS.APPROVE_ADS), publishAd);
router.patch("/ads/:id/reject", requirePermission(PERMISSIONS.REJECT_ADS), rejectAd);
router.patch(
    "/ads/:id/request-correction",
    requireAnyPermission(PERMISSIONS.REJECT_ADS, PERMISSIONS.APPROVE_ADS),
    requestCorrection
);
router.patch("/ads/:id/suspend", requirePermission(PERMISSIONS.SUSPEND_ADS), suspendAd);
router.patch(
    "/ads/:id/reactivate",
    requireAnyPermission(PERMISSIONS.SUSPEND_ADS, PERMISSIONS.APPROVE_ADS),
    reactivateAd
);
router.post("/ads/:id/notes", requirePermission(PERMISSIONS.VIEW_ADS), addModerationNote);
router.delete("/ads/:id", requirePermission(PERMISSIONS.DELETE_ADS), deleteAd);

// Edit Revisions
router.patch("/ads/:id/revisions/:revisionId/approve", requirePermission(PERMISSIONS.APPROVE_ADS), approveRevision);
router.patch("/ads/:id/revisions/:revisionId/reject", requirePermission(PERMISSIONS.REJECT_ADS), rejectRevision);

// Reports
router.get("/reports", requirePermission(PERMISSIONS.VIEW_REPORTS), getReports);
router.patch("/reports/:id/resolve", requirePermission(PERMISSIONS.RESOLVE_REPORTS), resolveReport);

// Settings & Contact Inbox
router.get("/settings", requirePermission(PERMISSIONS.MANAGE_SETTINGS), getSettings);
router.put("/settings", requirePermission(PERMISSIONS.MANAGE_SETTINGS), updateSettings);
router.get("/contact-messages", requirePermission(PERMISSIONS.MANAGE_SETTINGS), getContactMessages);
router.delete("/contact-messages/:id", requirePermission(PERMISSIONS.MANAGE_SETTINGS), deleteContactMessage);

export default router;
