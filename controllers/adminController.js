import crypto from "crypto";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import connectDB from "../config/db.js";

import Admin from "../models/Admin.js";
import User from "../models/User.js";
import Ad from "../models/Ad.js";
import AdRevision from "../models/AdRevision.js";
import Report from "../models/Report.js";
import Notification from "../models/Notification.js";
import ActivityLog from "../models/ActivityLog.js";
import ContactMessage from "../models/ContactMessage.js";
import Setting from "../models/Setting.js";
import OTP from "../models/OTP.js";
import {
    ALL_PERMISSIONS,
    ADMIN_ROLES,
    PERMISSION_METADATA,
    ROLE_DEFAULT_PERMISSIONS,
    ROLE_LABELS,
    resolveAdminPermissions,
    hasPermission,
    PERMISSIONS,
} from "../config/permissions.js";
import { normalizeMobile, sendNotifySMS, notifyAdPosterOnStatusUpdate } from "../utils/smsService.js";
import {
    escapeRegex,
    resolveCategoryAndSubCategory,
    buildCategoryFilterClause,
    buildSubCategoryFilterClause,
} from "../utils/categoryHelper.js";

import {
    generateTotpSecret,
    formatManualTotpKey,
    verifyTotpCode,
    buildOtpAuthUrl,
    generateQrDataUrl,
    encryptTotpSecret,
    decryptTotpSecret,
    generateBackupCodes,
    verifyAndConsumeBackupCode,
} from "../utils/totpService.js";

const generateAdminToken = (admin) => {
    return jwt.sign(
        {
            id: admin._id,
            type: "ADMIN",
            role: admin.role,
            tokenVersion: Number(admin.tokenVersion || 0),
        },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: process.env.ADMIN_JWT_EXPIRES_IN || "1d" }
    );
};

const generateAdmin2FAChallengeToken = (admin, type = "ADMIN_2FA_VERIFY") => {
    if (!process.env.JWT_SECRET) {
        throw new Error("Server authentication configuration error");
    }
    return jwt.sign(
        {
            id: admin._id,
            type,
            role: admin.role,
            tokenVersion: Number(admin.tokenVersion || 0),
        },
        process.env.JWT_SECRET,
        { algorithm: "HS256", expiresIn: type === "ADMIN_2FA_SETUP" ? "15m" : "10m" }
    );
};

const createPendingTotpSetup = async (admin) => {
    const secret = generateTotpSecret();
    const accountName = admin.email || admin.phone || admin.mobile || admin.name || "Admin";
    const otpauthUrl = buildOtpAuthUrl({
        secret,
        accountName,
        issuer: "WeligamaAds",
    });
    const qrCodeDataUrl = await generateQrDataUrl(otpauthUrl);

    admin.totpPendingSecret = encryptTotpSecret(secret);
    admin.totpPendingCreatedAt = new Date();
    await admin.save();

    return {
        qrCodeDataUrl,
        manualEntryKey: formatManualTotpKey(secret),
        issuer: "WeligamaAds",
        accountLabel: accountName,
    };
};

const generateOTP = () => crypto.randomInt(100000, 1000000).toString();
const hashOTP = (otp) => crypto.createHash("sha256").update(String(otp)).digest("hex");

const formatAdminResponse = (admin) => ({
    id: admin._id,
    _id: admin._id,
    name: admin.name,
    email: admin.email,
    phone: admin.phone || admin.mobile || "",
    mobile: admin.mobile || admin.phone || "",
    role: admin.role,
    roleLabel: ROLE_LABELS[admin.role] || admin.role,
    permissions: resolveAdminPermissions(admin),
    useCustomPermissions: Boolean(admin.useCustomPermissions),
    status: admin.status,
    totpEnabled: Boolean(admin.totpEnabled),
    totpVerifiedAt: admin.totpVerifiedAt || null,
    twoFactorMethod: admin.totpEnabled ? "GOOGLE_AUTHENTICATOR" : "SETUP_REQUIRED",
    lastLoginAt: admin.lastLoginAt || null,
});

const maskPhoneNumber = (rawPhone) =>
    String(rawPhone || "").replace(/^(\d{2,3})\d+(\d{3})$/, "$1*****$2");

const buildIdentifierQuery = (rawIdentifier) => {
    const identifier = String(rawIdentifier || "").trim();
    const lower = identifier.toLowerCase();
    let phoneNormalized = identifier.replace(/[\s\-()]+/g, "");
    let phone94 = phoneNormalized;
    if (phoneNormalized.startsWith("+94")) {
        phone94 = phoneNormalized.slice(1);
        phoneNormalized = "0" + phoneNormalized.slice(3);
    } else if (phoneNormalized.startsWith("94") && phoneNormalized.length === 11) {
        phoneNormalized = "0" + phoneNormalized.slice(2);
    } else if (phoneNormalized.startsWith("0") && phoneNormalized.length === 10) {
        phone94 = "94" + phoneNormalized.slice(1);
    }

    return {
        identifier,
        lower,
        phoneNormalized,
        query: {
            $or: [
                ...(lower.includes("@") ? [{ email: lower }] : []),
                { phone: identifier },
                { phone: phoneNormalized },
                { phone: phone94 },
                { mobile: identifier },
                { mobile: phoneNormalized },
                { mobile: phone94 },
            ],
        },
    };
};

const createAdminOTP = async (phone, purpose, prefix, { reuseRecentOnCooldown = false } = {}) => {
    const normalizedMobile = normalizeMobile(phone);
    const recent = await OTP.findOne({
        mobile: normalizedMobile,
        purpose,
        verified: false,
        expiresAt: { $gt: new Date() },
        createdAt: { $gt: new Date(Date.now() - 60 * 1000) },
    });
    if (recent) {
        const elapsed = Math.floor((Date.now() - new Date(recent.createdAt).getTime()) / 1000);
        const remaining = Math.max(1, 60 - elapsed);
        if (reuseRecentOnCooldown) {
            return { normalizedMobile, reused: true, cooldownSeconds: remaining };
        }
        const err = new Error(`Please wait ${remaining} seconds before requesting another OTP.`);
        err.statusCode = 429;
        throw err;
    }

    await OTP.deleteMany({ mobile: normalizedMobile, purpose });
    const otp = generateOTP();
    await OTP.create({
        mobile: normalizedMobile,
        otpHash: hashOTP(otp),
        purpose,
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });

    await sendNotifySMS(normalizedMobile, `${prefix} ${otp}. Expires in 5 minutes.`);
    return { normalizedMobile, reused: false, cooldownSeconds: 60 };
};

// ========================================
// ADMIN AUTHENTICATION
// ========================================

export const login = async (req, res) => {
    try {
        if (mongoose.connection.readyState !== 1 && process.env.MONGO_URI) {
            await connectDB().catch(() => {});
        }

        const rawIdentifier = req.body?.identifier || req.body?.email || req.body?.phone || "";
        const password = typeof req.body?.password === "string" ? req.body.password : "";

        if (!String(rawIdentifier).trim() || !password) {
            return res.status(400).json({
                success: false,
                message: "Email or mobile number and password are required",
            });
        }

        const { identifier, lower, phoneNormalized, query } = buildIdentifierQuery(rawIdentifier);

        const admin = await Admin.findOne(query).select(
            "+password +totpSecret +totpPendingSecret +totpPendingCreatedAt +totpLastUsedStep +totpFailedAttempts +totpLockedUntil"
        );

        if (!admin) {
            // Backward compatibility: check legacy User account with elevated admin role
            const legacyUser = await User.findOne({
                $or: [{ email: lower }, { phone: identifier }, { phone: phoneNormalized }],
                role: { $in: ["SUPER_ADMIN", "ADMIN", "MODERATOR", "AD_MANAGER"] },
            });

            // Never permit legacy User collection rows to bypass 2FA when 2FA is active
            if (legacyUser && legacyUser.password && process.env.ADMIN_2FA_ENABLED === "false") {
                if (legacyUser.status === "SUSPENDED") {
                    return res.status(403).json({ success: false, message: "Account is suspended" });
                }
                const matchLegacy = await bcrypt.compare(password, legacyUser.password);
                if (matchLegacy) {
                    const token = jwt.sign(
                        { id: legacyUser._id, tokenVersion: Number(legacyUser.tokenVersion || 0) },
                        process.env.JWT_SECRET,
                        {
                            algorithm: "HS256",
                            expiresIn: process.env.ADMIN_JWT_EXPIRES_IN || "1d",
                        }
                    );
                    const legacyAdminData = formatAdminResponse({
                        _id: legacyUser._id,
                        name: [legacyUser.firstName, legacyUser.lastName].filter(Boolean).join(" ") || "Admin",
                        email: legacyUser.email || "",
                        phone: legacyUser.phone,
                        role: legacyUser.role,
                        status: "ACTIVE",
                        permissions: [],
                        useCustomPermissions: false,
                    });
                    return res.json({
                        success: true,
                        message: "Admin login successful",
                        token,
                        admin: legacyAdminData,
                    });
                }
            }

            return res.status(401).json({
                success: false,
                message: "Invalid admin credentials",
            });
        }

        if (admin.status !== "ACTIVE") {
            return res.status(403).json({
                success: false,
                message: "Admin account is deactivated",
            });
        }

        const isMatch = await admin.matchPassword(password);
        if (!isMatch) {
            return res.status(401).json({
                success: false,
                message: "Invalid admin credentials",
            });
        }

        // Enforce Google Authenticator 2FA whenever ADMIN_2FA_ENABLED is not explicitly "false"
        // or whenever the admin account already has Google Authenticator linked.
        const require2FA = process.env.ADMIN_2FA_ENABLED !== "false" || Boolean(admin.totpEnabled);
        if (require2FA) {
            if (admin.totpLockedUntil && new Date(admin.totpLockedUntil) > new Date()) {
                const waitSeconds = Math.max(
                    1,
                    Math.ceil((new Date(admin.totpLockedUntil).getTime() - Date.now()) / 1000)
                );
                return res.status(429).json({
                    success: false,
                    message: `Too many invalid authenticator attempts. Try again in ${waitSeconds} seconds.`,
                });
            }

            if (admin.totpEnabled && admin.totpSecret) {
                const challengeToken = generateAdmin2FAChallengeToken(admin, "ADMIN_2FA_VERIFY");
                return res.json({
                    success: true,
                    requires2FA: true,
                    twoFactorMethod: "GOOGLE_AUTHENTICATOR",
                    challengeToken,
                    admin: {
                        id: admin._id,
                        name: admin.name,
                        role: admin.role,
                        roleLabel: ROLE_LABELS[admin.role] || admin.role,
                    },
                    message: "Enter the 6-digit code from Google Authenticator.",
                });
            }

            // Admin/Super Admin has not linked Google Authenticator yet -> initiate setup on login
            const setupPayload = await createPendingTotpSetup(admin);
            const challengeToken = generateAdmin2FAChallengeToken(admin, "ADMIN_2FA_SETUP");
            return res.json({
                success: true,
                requires2FASetup: true,
                twoFactorMethod: "GOOGLE_AUTHENTICATOR",
                challengeToken,
                ...setupPayload,
                admin: {
                    id: admin._id,
                    name: admin.name,
                    role: admin.role,
                    roleLabel: ROLE_LABELS[admin.role] || admin.role,
                },
                message: "Link Google Authenticator to your account to complete sign-in.",
            });
        }

        admin.lastLoginAt = new Date();
        await admin.save();

        const token = generateAdminToken(admin);
        const adminData = formatAdminResponse(admin);

        await ActivityLog.create({
            action: "ADMIN_LOGIN",
            actorType: "ADMIN",
            admin: admin._id,
            description: `Admin logged in: ${admin.email || admin.phone} (${admin.role})`,
        }).catch(() => {});

        return res.json({
            success: true,
            message: "Admin login successful",
            token,
            admin: adminData,
        });
    } catch (error) {
        console.error("Admin login error:", error);
        const isDbNetError =
            error.name?.includes("Mongo") ||
            String(error.message || "").includes("ECONNRESET");
        return res.status(error.statusCode || (isDbNetError ? 503 : 500)).json({
            success: false,
            message: isDbNetError
                ? "Database connection interrupted. Please try again in a moment."
                : error.message || "Admin login failed",
        });
    }
};

export const verifyLogin2FA = async (req, res) => {
    try {
        if (mongoose.connection.readyState !== 1 && process.env.MONGO_URI) {
            await connectDB().catch(() => {});
        }

        const challengeToken = typeof req.body?.challengeToken === "string" ? req.body.challengeToken.trim() : "";
        const code =
            typeof req.body?.code === "string" || typeof req.body?.code === "number"
                ? String(req.body.code).trim()
                : "";
        if (!challengeToken || !code) {
            return res.status(400).json({
                success: false,
                message: "Verification challenge and authenticator code are required",
            });
        }

        let decoded;
        try {
            decoded = jwt.verify(challengeToken, process.env.JWT_SECRET, { algorithms: ["HS256"] });
        } catch {
            return res.status(401).json({
                success: false,
                message: "2FA session expired. Please sign in with your password again.",
            });
        }

        if (decoded?.type !== "ADMIN_2FA_VERIFY" || !decoded?.id) {
            return res.status(401).json({
                success: false,
                message: "Invalid 2FA verification token",
            });
        }

        const admin = await Admin.findById(decoded.id).select(
            "+totpSecret +totpLastUsedStep +totpFailedAttempts +totpLockedUntil +totpBackupCodes"
        );
        if (!admin || admin.status !== "ACTIVE") {
            return res.status(403).json({ success: false, message: "Admin account unavailable" });
        }

        if (Number(decoded.tokenVersion || 0) !== Number(admin.tokenVersion || 0)) {
            return res.status(401).json({
                success: false,
                message: "Session invalidated. Please sign in again.",
            });
        }

        if (!admin.totpEnabled || !admin.totpSecret) {
            return res.status(400).json({
                success: false,
                message: "Google Authenticator is not linked for this account yet",
            });
        }

        if (admin.totpLockedUntil && new Date(admin.totpLockedUntil) > new Date()) {
            const waitSeconds = Math.max(
                1,
                Math.ceil((new Date(admin.totpLockedUntil).getTime() - Date.now()) / 1000)
            );
            return res.status(429).json({
                success: false,
                message: `Too many invalid authenticator codes. Try again in ${waitSeconds} seconds.`,
            });
        }

        const plainSecret = decryptTotpSecret(admin.totpSecret);
        const totpResult = verifyTotpCode(plainSecret, code, {
            window: 1,
            lastUsedStep: admin.totpLastUsedStep,
        });

        if (totpResult.valid) {
            admin.totpLastUsedStep = totpResult.step;
            admin.totpFailedAttempts = 0;
            admin.totpLockedUntil = null;
            admin.lastLoginAt = new Date();
            await admin.save();

            const token = generateAdminToken(admin);
            const adminData = formatAdminResponse(admin);

            await ActivityLog.create({
                action: "ADMIN_LOGIN",
                actorType: "ADMIN",
                admin: admin._id,
                description: `Admin logged in via Google Authenticator 2FA: ${admin.email || admin.phone} (${admin.role})`,
            }).catch(() => {});

            return res.json({
                success: true,
                message: "Admin login successful",
                token,
                admin: adminData,
            });
        }

        const backupResult = verifyAndConsumeBackupCode(admin.totpBackupCodes || [], code);
        if (backupResult.valid) {
            admin.markModified("totpBackupCodes");
            admin.totpFailedAttempts = 0;
            admin.totpLockedUntil = null;
            admin.lastLoginAt = new Date();
            await admin.save();

            const token = generateAdminToken(admin);
            const adminData = formatAdminResponse(admin);

            await ActivityLog.create({
                action: "ADMIN_LOGIN",
                actorType: "ADMIN",
                admin: admin._id,
                description: `Admin logged in via 2FA recovery code: ${admin.email || admin.phone} (${admin.role})`,
            }).catch(() => {});

            return res.json({
                success: true,
                usedBackupCode: true,
                remainingBackupCodes: backupResult.remainingCount,
                message: "Admin login successful using recovery code",
                token,
                admin: adminData,
            });
        }

        admin.totpFailedAttempts = Number(admin.totpFailedAttempts || 0) + 1;
        if (admin.totpFailedAttempts >= 5) {
            admin.totpLockedUntil = new Date(Date.now() + 5 * 60 * 1000);
            admin.totpFailedAttempts = 0;
            await admin.save();
            return res.status(429).json({
                success: false,
                message: "Too many invalid authenticator codes. Please wait 5 minutes before trying again.",
            });
        }
        await admin.save();

        return res.status(400).json({
            success: false,
            message: totpResult.replayed
                ? "This code has already been used. Wait for the next 6-digit code in Google Authenticator."
                : "Invalid Google Authenticator code",
        });
    } catch (error) {
        console.error("Verify login 2FA error:", error);
        res.status(500).json({ success: false, message: "2FA verification failed" });
    }
};

export const completeLogin2FASetup = async (req, res) => {
    try {
        if (mongoose.connection.readyState !== 1 && process.env.MONGO_URI) {
            await connectDB().catch(() => {});
        }

        const challengeToken = typeof req.body?.challengeToken === "string" ? req.body.challengeToken.trim() : "";
        const code =
            typeof req.body?.code === "string" || typeof req.body?.code === "number"
                ? String(req.body.code).trim()
                : "";
        if (!challengeToken || !code) {
            return res.status(400).json({
                success: false,
                message: "Setup challenge and 6-digit Google Authenticator code are required",
            });
        }

        let decoded;
        try {
            decoded = jwt.verify(challengeToken, process.env.JWT_SECRET, { algorithms: ["HS256"] });
        } catch {
            return res.status(401).json({
                success: false,
                message: "2FA setup session expired. Please sign in with your password again.",
            });
        }

        if (decoded?.type !== "ADMIN_2FA_SETUP" || !decoded?.id) {
            return res.status(401).json({
                success: false,
                message: "Invalid 2FA setup token",
            });
        }

        const admin = await Admin.findById(decoded.id).select(
            "+totpPendingSecret +totpPendingCreatedAt +totpFailedAttempts +totpLockedUntil +totpBackupCodes"
        );
        if (!admin || admin.status !== "ACTIVE") {
            return res.status(403).json({ success: false, message: "Admin account unavailable" });
        }

        if (Number(decoded.tokenVersion || 0) !== Number(admin.tokenVersion || 0)) {
            return res.status(401).json({
                success: false,
                message: "Session invalidated. Please sign in again.",
            });
        }

        if (admin.totpLockedUntil && new Date(admin.totpLockedUntil) > new Date()) {
            const waitSeconds = Math.max(
                1,
                Math.ceil((new Date(admin.totpLockedUntil).getTime() - Date.now()) / 1000)
            );
            return res.status(429).json({
                success: false,
                message: `Too many invalid attempts. Try again in ${waitSeconds} seconds.`,
            });
        }

        const pendingAgeMs = admin.totpPendingCreatedAt
            ? Date.now() - new Date(admin.totpPendingCreatedAt).getTime()
            : Infinity;
        if (!admin.totpPendingSecret || pendingAgeMs > 15 * 60 * 1000) {
            return res.status(400).json({
                success: false,
                message: "2FA setup QR expired. Please sign in again to generate a fresh QR code.",
            });
        }

        const pendingSecret = decryptTotpSecret(admin.totpPendingSecret);
        const totpResult = verifyTotpCode(pendingSecret, code, { window: 1 });
        if (!totpResult.valid) {
            admin.totpFailedAttempts = Number(admin.totpFailedAttempts || 0) + 1;
            if (admin.totpFailedAttempts >= 5) {
                admin.totpLockedUntil = new Date(Date.now() + 5 * 60 * 1000);
                admin.totpFailedAttempts = 0;
                await admin.save();
                return res.status(429).json({
                    success: false,
                    message: "Too many invalid attempts. Please wait 5 minutes and try again.",
                });
            }
            await admin.save();
            return res.status(400).json({
                success: false,
                message: "Invalid 6-digit code. Enter the current code shown in Google Authenticator.",
            });
        }

        const { plainCodes, storedEntries } = generateBackupCodes(8);
        admin.totpSecret = admin.totpPendingSecret;
        admin.totpPendingSecret = null;
        admin.totpPendingCreatedAt = null;
        admin.totpEnabled = true;
        admin.totpVerifiedAt = new Date();
        admin.totpLastUsedStep = totpResult.step;
        admin.totpFailedAttempts = 0;
        admin.totpLockedUntil = null;
        admin.totpBackupCodes = storedEntries;
        admin.requireOtp = true;
        admin.lastLoginAt = new Date();
        await admin.save();

        const token = generateAdminToken(admin);
        const adminData = formatAdminResponse(admin);

        await Promise.all([
            ActivityLog.create({
                action: "ADMIN_2FA_ENABLED",
                actorType: "ADMIN",
                admin: admin._id,
                description: `Linked Google Authenticator 2FA for ${admin.email || admin.phone} (${admin.role})`,
            }).catch(() => {}),
            ActivityLog.create({
                action: "ADMIN_LOGIN",
                actorType: "ADMIN",
                admin: admin._id,
                description: `Admin logged in after linking Google Authenticator: ${admin.email || admin.phone}`,
            }).catch(() => {}),
        ]);

        return res.json({
            success: true,
            message: "Google Authenticator linked successfully.",
            token,
            admin: adminData,
            backupCodes: plainCodes,
        });
    } catch (error) {
        console.error("Complete login 2FA setup error:", error);
        res.status(500).json({ success: false, message: "Failed to link Google Authenticator" });
    }
};

export const forgotPassword = async (req, res) => {
    try {
        if (mongoose.connection.readyState !== 1 && process.env.MONGO_URI) {
            await connectDB().catch(() => {});
        }

        const rawIdentifier = req.body.identifier || req.body.email || req.body.phone || "";
        if (!String(rawIdentifier).trim()) {
            return res.status(400).json({ success: false, message: "Email or mobile number is required" });
        }

        const { query } = buildIdentifierQuery(rawIdentifier);
        const admin = await Admin.findOne(query);
        if (!admin || admin.status !== "ACTIVE") {
            return res.status(404).json({ success: false, message: "Active admin account not found" });
        }

        await createAdminOTP(
            admin.phone || admin.mobile,
            "ADMIN_PASSWORD_RESET",
            "Your WeligamaAds admin password reset OTP is"
        );

        const rawPhone = String(admin.phone || admin.mobile);
        res.json({
            success: true,
            message: "Password reset OTP sent to registered mobile.",
            adminId: admin._id,
            mobile: maskPhoneNumber(rawPhone),
        });
    } catch (error) {
        res.status(error.statusCode || 500).json({ success: false, message: error.message });
    }
};

export const verifyResetOTP = async (req, res) => {
    try {
        const { adminId, otp } = req.body;
        const admin = await Admin.findById(adminId);
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const normalizedMobile = normalizeMobile(admin.phone || admin.mobile);
        const otpRecord = await OTP.findOne({
            mobile: normalizedMobile,
            purpose: "ADMIN_PASSWORD_RESET",
            verified: false,
        }).sort({ createdAt: -1 });

        if (!otpRecord || otpRecord.expiresAt < new Date()) {
            return res.status(400).json({ success: false, message: "Invalid or expired OTP" });
        }

        if (hashOTP(String(otp).trim()) !== otpRecord.otpHash) {
            otpRecord.attempts += 1;
            await otpRecord.save();
            return res.status(400).json({ success: false, message: "Invalid OTP" });
        }

        otpRecord.verified = true;
        await otpRecord.save();
        res.json({ success: true, message: "OTP verified" });
    } catch (error) {
        res.status(500).json({ success: false, message: "OTP verification failed" });
    }
};

export const resetPassword = async (req, res) => {
    try {
        const { adminId, newPassword } = req.body;
        if (!adminId || !newPassword || newPassword.length < 6) {
            return res.status(400).json({ success: false, message: "Valid admin ID and 6+ character password required" });
        }

        const admin = await Admin.findById(adminId).select("+password");
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const normalizedMobile = normalizeMobile(admin.phone || admin.mobile);
        const otpRecord = await OTP.findOne({
            mobile: normalizedMobile,
            purpose: "ADMIN_PASSWORD_RESET",
            verified: true,
        }).sort({ createdAt: -1 });

        if (!otpRecord || otpRecord.expiresAt < new Date()) {
            return res.status(400).json({ success: false, message: "Verify OTP before resetting password" });
        }

        admin.password = await bcrypt.hash(newPassword, 12);
        admin.tokenVersion = Number(admin.tokenVersion || 0) + 1;
        await admin.save();
        await OTP.deleteOne({ _id: otpRecord._id });

        await ActivityLog.create({
            action: "ADMIN_PASSWORD_RESET",
            actorType: "ADMIN",
            admin: admin._id,
            description: `Admin password reset: ${admin.email}`,
        }).catch(() => {});

        res.json({ success: true, message: "Admin password reset successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to reset password" });
    }
};

export const logoutAll = async (req, res) => {
    try {
        if (!req.admin.isLegacyUserAdmin) {
            await Admin.findByIdAndUpdate(req.admin._id, { $inc: { tokenVersion: 1 } });
        }
        res.json({ success: true, message: "Logged out of all devices" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to logout all sessions" });
    }
};

export const getAdminProfile = async (req, res) => {
    res.json({
        success: true,
        admin: formatAdminResponse(req.admin),
    });
};

export const updateAdminProfile = async (req, res) => {
    try {
        if (req.admin.isLegacyUserAdmin) {
            return res.status(400).json({ success: false, message: "Legacy user admin profile cannot be edited here" });
        }

        const admin = await Admin.findById(req.admin._id);
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const { name, email, phone, mobile } = req.body;
        if (name !== undefined) admin.name = name.trim();
        if (email !== undefined) {
            const cleanEmail = email.trim().toLowerCase();
            admin.email = cleanEmail || undefined;
        }
        const nextPhone = phone !== undefined ? phone.trim() : mobile !== undefined ? mobile.trim() : undefined;
        if (nextPhone !== undefined) {
            admin.phone = nextPhone;
            admin.mobile = nextPhone;
        }

        await admin.save();

        res.json({
            success: true,
            message: "Admin profile updated",
            admin: formatAdminResponse(admin),
        });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Email or phone is already used by another admin" });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to update profile" });
    }
};

export const getAdmin2FAStatus = async (req, res) => {
    try {
        if (req.admin.isLegacyUserAdmin) {
            return res.json({
                success: true,
                totpEnabled: false,
                totpVerifiedAt: null,
                remainingBackupCodes: 0,
                enforced: process.env.ADMIN_2FA_ENABLED !== "false",
            });
        }

        const admin = await Admin.findById(req.admin._id).select("+totpBackupCodes");
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const remainingBackupCodes = (admin.totpBackupCodes || []).filter((c) => c && !c.usedAt).length;
        return res.json({
            success: true,
            totpEnabled: Boolean(admin.totpEnabled),
            totpVerifiedAt: admin.totpVerifiedAt || null,
            remainingBackupCodes,
            enforced: process.env.ADMIN_2FA_ENABLED !== "false",
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load 2FA status" });
    }
};

export const initAdmin2FASetup = async (req, res) => {
    try {
        if (req.admin.isLegacyUserAdmin) {
            return res.status(400).json({
                success: false,
                message: "Legacy user admin accounts cannot configure Google Authenticator here",
            });
        }

        const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
        if (!currentPassword) {
            return res.status(400).json({
                success: false,
                message: "Current password is required to configure Google Authenticator",
            });
        }

        const admin = await Admin.findById(req.admin._id).select(
            "+password +totpPendingSecret +totpPendingCreatedAt"
        );
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const match = await admin.matchPassword(currentPassword);
        if (!match) {
            return res.status(400).json({ success: false, message: "Current password is incorrect" });
        }

        const setupPayload = await createPendingTotpSetup(admin);
        return res.json({
            success: true,
            ...setupPayload,
            message: "Scan the QR code in Google Authenticator and enter the 6-digit code to confirm.",
        });
    } catch (error) {
        console.error("Init 2FA setup error:", error);
        res.status(500).json({ success: false, message: "Failed to initialize Google Authenticator setup" });
    }
};

export const verifyAdmin2FASetup = async (req, res) => {
    try {
        if (req.admin.isLegacyUserAdmin) {
            return res.status(400).json({
                success: false,
                message: "Legacy user admin accounts cannot configure Google Authenticator here",
            });
        }

        const code =
            typeof req.body?.code === "string" || typeof req.body?.code === "number"
                ? String(req.body.code).trim()
                : "";
        if (!code) {
            return res.status(400).json({
                success: false,
                message: "6-digit Google Authenticator code is required",
            });
        }

        const admin = await Admin.findById(req.admin._id).select(
            "+totpPendingSecret +totpPendingCreatedAt +totpBackupCodes"
        );
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const pendingAgeMs = admin.totpPendingCreatedAt
            ? Date.now() - new Date(admin.totpPendingCreatedAt).getTime()
            : Infinity;
        if (!admin.totpPendingSecret || pendingAgeMs > 15 * 60 * 1000) {
            return res.status(400).json({
                success: false,
                message: "2FA setup session expired. Please generate a fresh QR code.",
            });
        }

        const pendingSecret = decryptTotpSecret(admin.totpPendingSecret);
        const totpResult = verifyTotpCode(pendingSecret, code, { window: 1 });
        if (!totpResult.valid) {
            return res.status(400).json({
                success: false,
                message: "Invalid 6-digit code. Enter the current code shown in Google Authenticator.",
            });
        }

        const { plainCodes, storedEntries } = generateBackupCodes(8);
        const wasAlreadyEnabled = Boolean(admin.totpEnabled);

        admin.totpSecret = admin.totpPendingSecret;
        admin.totpPendingSecret = null;
        admin.totpPendingCreatedAt = null;
        admin.totpEnabled = true;
        admin.totpVerifiedAt = new Date();
        admin.totpLastUsedStep = totpResult.step;
        admin.totpFailedAttempts = 0;
        admin.totpLockedUntil = null;
        admin.totpBackupCodes = storedEntries;
        admin.requireOtp = true;
        await admin.save();

        await ActivityLog.create({
            action: wasAlreadyEnabled ? "ADMIN_2FA_ROTATED" : "ADMIN_2FA_ENABLED",
            actorType: "ADMIN",
            admin: admin._id,
            description: `${wasAlreadyEnabled ? "Re-linked" : "Linked"} Google Authenticator 2FA for ${admin.name}`,
        }).catch(() => {});

        return res.json({
            success: true,
            message: "Google Authenticator linked successfully.",
            admin: formatAdminResponse(admin),
            backupCodes: plainCodes,
        });
    } catch (error) {
        console.error("Verify 2FA setup error:", error);
        res.status(500).json({ success: false, message: "Failed to verify Google Authenticator code" });
    }
};

export const regenerateAdminBackupCodes = async (req, res) => {
    try {
        if (req.admin.isLegacyUserAdmin) {
            return res.status(400).json({ success: false, message: "Not available for legacy accounts" });
        }

        const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
        if (!currentPassword) {
            return res.status(400).json({ success: false, message: "Current password is required" });
        }

        const admin = await Admin.findById(req.admin._id).select("+password +totpBackupCodes");
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });
        if (!admin.totpEnabled) {
            return res.status(400).json({ success: false, message: "Link Google Authenticator first" });
        }

        const match = await admin.matchPassword(currentPassword);
        if (!match) {
            return res.status(400).json({ success: false, message: "Current password is incorrect" });
        }

        const { plainCodes, storedEntries } = generateBackupCodes(8);
        admin.totpBackupCodes = storedEntries;
        await admin.save();

        await ActivityLog.create({
            action: "ADMIN_2FA_BACKUP_REGENERATED",
            actorType: "ADMIN",
            admin: admin._id,
            description: `Regenerated 2FA recovery codes for ${admin.name}`,
        }).catch(() => {});

        return res.json({
            success: true,
            message: "New recovery codes generated. Save them in a safe place.",
            backupCodes: plainCodes,
            remainingBackupCodes: plainCodes.length,
        });
    } catch (error) {
        console.error("Regenerate backup codes error:", error);
        res.status(500).json({ success: false, message: "Failed to regenerate recovery codes" });
    }
};

export const changeAdminPassword = async (req, res) => {
    try {
        const { currentPassword, newPassword } = req.body;
        if (!currentPassword || !newPassword || newPassword.length < 6) {
            return res.status(400).json({ success: false, message: "Current password and 6+ char new password required" });
        }

        const admin = await Admin.findById(req.admin._id).select("+password");
        if (!admin) return res.status(404).json({ success: false, message: "Admin not found" });

        const match = await admin.matchPassword(currentPassword);
        if (!match) {
            return res.status(400).json({ success: false, message: "Current password is incorrect" });
        }

        admin.password = await bcrypt.hash(newPassword, 12);
        admin.tokenVersion = Number(admin.tokenVersion || 0) + 1;
        await admin.save();

        res.json({ success: true, message: "Password changed successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to change password" });
    }
};

// ========================================
// ADMIN STAFF & ROLE PERMISSIONS
// ========================================

export const getPermissionsMeta = async (req, res) => {
    res.json({
        success: true,
        roles: ADMIN_ROLES.map((r) => ({
            key: r,
            label: ROLE_LABELS[r] || r,
            defaultPermissions: ROLE_DEFAULT_PERMISSIONS[r] || [],
        })),
        permissions: PERMISSION_METADATA,
    });
};

export const getAdminStaff = async (req, res) => {
    try {
        const staff = await Admin.find().sort({ createdAt: -1 }).lean();
        res.json({
            success: true,
            staff: staff.map(formatAdminResponse),
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load admin staff" });
    }
};

export const createAdminStaff = async (req, res) => {
    try {
        const { name, email, phone, mobile, password, role, permissions, useCustomPermissions, status } = req.body;
        const contactPhone = (phone || mobile || "").trim();

        if (!name || !email || !contactPhone || !password) {
            return res.status(400).json({
                success: false,
                message: "Name, email, mobile/phone, and password are required",
            });
        }

        if (password.length < 6) {
            return res.status(400).json({ success: false, message: "Password must be at least 6 characters" });
        }

        const formattedRole = ADMIN_ROLES.includes(role) ? role : "MODERATOR";
        const hashedPassword = await bcrypt.hash(password, 12);

        const validPermissions = Array.isArray(permissions)
            ? permissions.filter((p) => ALL_PERMISSIONS.includes(p))
            : ROLE_DEFAULT_PERMISSIONS[formattedRole] || [];

        const created = await Admin.create({
            name: name.trim(),
            email: email.trim().toLowerCase(),
            phone: contactPhone,
            mobile: contactPhone,
            password: hashedPassword,
            role: formattedRole,
            permissions: validPermissions,
            useCustomPermissions: Boolean(useCustomPermissions),
            status: status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
        });

        await ActivityLog.create({
            action: "ADMIN_CREATED",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `Created staff account "${created.name}" (${created.role})`,
            metadata: { targetAdminId: created._id, role: created.role, permissions: resolveAdminPermissions(created) },
        }).catch(() => {});

        res.status(201).json({
            success: true,
            message: "Staff account created successfully",
            staff: formatAdminResponse(created),
        });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Email or phone already exists" });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to create staff account" });
    }
};

export const updateAdminStaff = async (req, res) => {
    try {
        const target = await Admin.findById(req.params.id);
        if (!target) {
            return res.status(404).json({ success: false, message: "Admin account not found" });
        }

        const { name, email, phone, mobile, role, permissions, useCustomPermissions, status, password } = req.body;
        const previousRole = target.role;
        const previousPerms = resolveAdminPermissions(target);

        if (name !== undefined) target.name = name.trim();
        if (email !== undefined) target.email = email.trim().toLowerCase();
        const contactPhone = phone !== undefined ? phone.trim() : mobile !== undefined ? mobile.trim() : undefined;
        if (contactPhone !== undefined) {
            target.phone = contactPhone;
            target.mobile = contactPhone;
        }
        if (role !== undefined && ADMIN_ROLES.includes(role)) {
            target.role = role;
        }
        if (useCustomPermissions !== undefined) {
            target.useCustomPermissions = Boolean(useCustomPermissions);
        }
        if (Array.isArray(permissions)) {
            target.permissions = permissions.filter((p) => ALL_PERMISSIONS.includes(p));
        } else if (role !== undefined && !target.useCustomPermissions) {
            target.permissions = ROLE_DEFAULT_PERMISSIONS[target.role] || [];
        }
        if (status !== undefined) {
            target.status = status === "INACTIVE" ? "INACTIVE" : "ACTIVE";
        }
        if (password && password.length >= 6) {
            target.password = await bcrypt.hash(password, 12);
            target.tokenVersion = Number(target.tokenVersion || 0) + 1;
        }

        await target.save();

        const newPerms = resolveAdminPermissions(target);
        const permsChanged =
            previousRole !== target.role ||
            JSON.stringify([...previousPerms].sort()) !== JSON.stringify([...newPerms].sort());

        await ActivityLog.create({
            action: permsChanged ? "PERMISSION_CHANGED" : "ADMIN_UPDATED",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `${permsChanged ? "Updated role/permissions" : "Updated profile"} for ${target.name} (${target.role})`,
            metadata: { targetAdminId: target._id, role: target.role, permissions: newPerms },
        }).catch(() => {});

        res.json({
            success: true,
            message: "Staff account updated",
            staff: formatAdminResponse(target),
        });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Email or phone already in use" });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to update staff account" });
    }
};

export const changeAdminStaffStatus = async (req, res) => {
    try {
        if (req.params.id === String(req.admin._id)) {
            return res.status(400).json({ success: false, message: "You cannot deactivate your own account" });
        }

        const target = await Admin.findById(req.params.id);
        if (!target) return res.status(404).json({ success: false, message: "Admin account not found" });

        target.status = req.body.status === "INACTIVE" ? "INACTIVE" : "ACTIVE";
        if (target.status === "INACTIVE") {
            target.tokenVersion = Number(target.tokenVersion || 0) + 1;
        }
        await target.save();

        await ActivityLog.create({
            action: "ADMIN_STATUS_CHANGED",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `Admin "${target.name}" marked as ${target.status}`,
            metadata: { targetAdminId: target._id, status: target.status },
        }).catch(() => {});

        res.json({ success: true, message: `Admin marked ${target.status}`, staff: formatAdminResponse(target) });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to change admin status" });
    }
};

export const resetStaff2FA = async (req, res) => {
    try {
        if (req.params.id === String(req.admin._id)) {
            return res.status(400).json({
                success: false,
                message: "Use My Admin Account to re-link your own Google Authenticator.",
            });
        }

        const target = await Admin.findById(req.params.id);
        if (!target) return res.status(404).json({ success: false, message: "Admin account not found" });

        target.totpEnabled = false;
        target.totpSecret = null;
        target.totpPendingSecret = null;
        target.totpPendingCreatedAt = null;
        target.totpVerifiedAt = null;
        target.totpLastUsedStep = null;
        target.totpFailedAttempts = 0;
        target.totpLockedUntil = null;
        target.totpBackupCodes = [];
        target.tokenVersion = Number(target.tokenVersion || 0) + 1;
        await target.save();

        await ActivityLog.create({
            action: "ADMIN_2FA_RESET",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `Reset Google Authenticator 2FA for ${target.name} (${target.role})`,
            metadata: { targetAdminId: target._id },
        }).catch(() => {});

        res.json({
            success: true,
            message: `Google Authenticator reset for ${target.name}. They will be prompted to link a new device on next login.`,
            staff: formatAdminResponse(target),
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to reset Google Authenticator for staff account" });
    }
};

export const deleteAdminStaff = async (req, res) => {
    try {
        if (req.params.id === String(req.admin._id)) {
            return res.status(400).json({ success: false, message: "You cannot delete your own account" });
        }

        const target = await Admin.findByIdAndDelete(req.params.id);
        if (!target) return res.status(404).json({ success: false, message: "Admin not found" });

        await ActivityLog.create({
            action: "ADMIN_DELETED",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `Deleted admin staff account: ${target.name} (${target.email})`,
        }).catch(() => {});

        res.json({ success: true, message: "Staff account deleted" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete staff account" });
    }
};

// ========================================
// USER MANAGEMENT
// ========================================

export const getUsers = async (req, res) => {
    try {
        const { search, status, accountType, page = 1, limit = 25 } = req.query;
        const filter = {};

        if (status) filter.status = status;
        if (accountType) filter.accountType = accountType;

        if (search) {
            const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
            filter.$or = [
                { firstName: regex },
                { lastName: regex },
                { phone: regex },
                { email: regex },
                { businessName: regex },
                { area: regex },
            ];
        }

        const pageNum = Math.max(Number(page) || 1, 1);
        const limitNum = Math.min(Math.max(Number(limit) || 25, 1), 100);
        const skip = (pageNum - 1) * limitNum;

        const [users, total] = await Promise.all([
            User.find(filter).select("-password").sort({ createdAt: -1 }).skip(skip).limit(limitNum).lean(),
            User.countDocuments(filter),
        ]);

        const userIds = users.map((u) => u._id);
        const adCounts = await Ad.aggregate([
            { $match: { user: { $in: userIds } } },
            {
                $group: {
                    _id: "$user",
                    totalAds: { $sum: 1 },
                    liveAds: {
                        $sum: { $cond: [{ $in: ["$status", ["approved", "published"]] }, 1, 0] },
                    },
                    pendingAds: {
                        $sum: { $cond: [{ $in: ["$status", ["pending", "pending_review"]] }, 1, 0] },
                    },
                },
            },
        ]);

        const countMap = {};
        adCounts.forEach((row) => {
            countMap[String(row._id)] = row;
        });

        const enriched = users.map((u) => ({
            ...u,
            name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim(),
            adStats: countMap[String(u._id)] || { totalAds: 0, liveAds: 0, pendingAds: 0 },
        }));

        res.json({
            success: true,
            users: enriched,
            total,
            page: pageNum,
            pages: Math.ceil(total / limitNum),
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load users" });
    }
};

export const getUser = async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select("-password").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found" });

        const [ads, recentActivity] = await Promise.all([
            Ad.find({ user: user._id }).sort({ createdAt: -1 }).limit(50).lean(),
            ActivityLog.find({ user: user._id }).sort({ createdAt: -1 }).limit(30).lean(),
        ]);

        res.json({
            success: true,
            user: {
                ...user,
                name: [user.firstName, user.lastName].filter(Boolean).join(" ").trim(),
            },
            ads,
            recentActivity,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load user details" });
    }
};

export const suspendUser = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ success: false, message: "User not found" });

        user.status = "SUSPENDED";
        user.suspendedReason = req.body?.reason?.trim() || "Suspended by administrator";
        user.suspendedAt = new Date();
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
        await user.save();

        await ActivityLog.create({
            action: "USER_SUSPENDED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: user._id,
            description: `User suspended: ${user.firstName || ""} ${user.lastName || ""} (${user.phone})`,
            metadata: { reason: user.suspendedReason },
        }).catch(() => {});

        res.json({ success: true, message: "User suspended successfully", user });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to suspend user" });
    }
};

export const reactivateUser = async (req, res) => {
    try {
        const user = await User.findById(req.params.id);
        if (!user) return res.status(404).json({ success: false, message: "User not found" });

        user.status = "ACTIVE";
        user.suspendedReason = "";
        user.suspendedAt = null;
        await user.save();

        await ActivityLog.create({
            action: "USER_REACTIVATED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: user._id,
            description: `User reactivated: ${user.firstName || ""} ${user.lastName || ""} (${user.phone})`,
        }).catch(() => {});

        res.json({ success: true, message: "User reactivated successfully", user });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to reactivate user" });
    }
};

export const deleteUser = async (req, res) => {
    try {
        const user = await User.findByIdAndDelete(req.params.id);
        if (!user) return res.status(404).json({ success: false, message: "User not found" });

        await ActivityLog.create({
            action: "USER_DELETED",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `Deleted user: ${user.firstName || ""} ${user.lastName || ""} (${user.phone})`,
        }).catch(() => {});

        res.json({ success: true, message: "User deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete user" });
    }
};

// ========================================
// ADVERTISEMENT MODERATION
// ========================================

const buildAdminAdFilter = async (query) => {
    const { status, category, subCategory, location, search } = query;
    const filter = {};

    if (status) {
        if (status === "pending_all") {
            filter.status = { $in: ["pending", "pending_review", "edit_pending"] };
        } else if (status === "live_all") {
            filter.status = { $in: ["approved", "published"] };
        } else if (status === "pending_review") {
            filter.status = { $in: ["pending", "pending_review"] };
        } else {
            filter.status = status;
        }
    }

    let resolvedCategoryDoc = null;
    if (category) {
        const { clause, categoryDoc } = await buildCategoryFilterClause(category);
        resolvedCategoryDoc = categoryDoc;
        if (clause) {
            filter.$and = filter.$and || [];
            filter.$and.push(clause);
        }
    }

    if (subCategory) {
        const subClause = buildSubCategoryFilterClause(subCategory, resolvedCategoryDoc);
        if (subClause) {
            filter.$and = filter.$and || [];
            filter.$and.push(subClause);
        }
    }

    if (location) {
        filter.location = { $regex: escapeRegex(String(location).trim()), $options: "i" };
    }

    if (search) {
        const regex = new RegExp(escapeRegex(search.trim()), "i");
        filter.$or = [
            { title: regex },
            { description: regex },
            { location: regex },
            { category: regex },
            { subCategory: regex },
            { brand: regex },
            { model: regex },
            { companyName: regex },
            { businessName: regex },
        ];
    }

    return filter;
};

export const getAds = async (req, res) => {
    try {
        const { sort = "newest", page = 1, limit = 20 } = req.query;
        const filter = await buildAdminAdFilter(req.query);

        const sortMap = {
            newest: { createdAt: -1 },
            oldest: { createdAt: 1 },
            price_asc: { price: 1, createdAt: -1 },
            price_desc: { price: -1, createdAt: -1 },
            most_viewed: { views: -1, createdAt: -1 },
        };

        const pageNum = Math.max(Number(page) || 1, 1);
        const limitNum = Math.min(Math.max(Number(limit) || 20, 1), 100);
        const skip = (pageNum - 1) * limitNum;

        const [ads, total, countsAgg] = await Promise.all([
            Ad.find(filter)
                .populate("user", "firstName lastName phone area businessName")
                .populate("approvedBy", "name email")
                .populate("rejectedBy", "name email")
                .populate("suspendedBy", "name email")
                .sort(sortMap[sort] || sortMap.newest)
                .skip(skip)
                .limit(limitNum)
                .lean(),
            Ad.countDocuments(filter),
            Ad.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
        ]);

        const counts = {};
        countsAgg.forEach((c) => {
            counts[c._id || "unknown"] = c.count;
        });

        res.json({
            success: true,
            ads,
            total,
            page: pageNum,
            pages: Math.ceil(total / limitNum),
            counts,
        });
    } catch (error) {
        console.error("Admin get ads error:", error);
        res.status(500).json({ success: false, message: "Failed to load advertisements" });
    }
};

export const getAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id)
            .populate("user", "firstName lastName phone email area accountType businessName status createdAt")
            .populate("approvedBy", "name email role")
            .populate("rejectedBy", "name email role")
            .populate("suspendedBy", "name email role")
            .lean();

        if (!ad) {
            return res.status(404).json({ success: false, message: "Advertisement not found" });
        }

        const [revisions, reports] = await Promise.all([
            AdRevision.find({ ad: ad._id }).populate("submittedBy", "firstName lastName phone").sort({ createdAt: -1 }).lean(),
            Report.find({ ad: ad._id }).sort({ createdAt: -1 }).lean(),
        ]);

        res.json({
            success: true,
            ad,
            revisions,
            reports,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to get advertisement" });
    }
};

export const createAdminAd = async (req, res) => {
    try {
        const imagePaths = req.files?.length ? req.files.map((f) => f.path) : [];
        let customAttributes = {};
        if (typeof req.body.customAttributes === "string" && req.body.customAttributes.trim()) {
            try {
                customAttributes = JSON.parse(req.body.customAttributes);
            } catch {
                return res.status(400).json({ success: false, message: "Invalid customAttributes JSON" });
            }
        } else if (req.body.customAttributes && typeof req.body.customAttributes === "object") {
            customAttributes = req.body.customAttributes;
        }

        const requestedStatus = ["draft", "pending_review", "approved", "published"].includes(req.body.status)
            ? req.body.status
            : "published";

        const canApproveDirectly = hasPermission(req.admin, PERMISSIONS.APPROVE_ADS);
        const targetStatus =
            (requestedStatus === "published" || requestedStatus === "approved") && !canApproveDirectly
                ? "pending_review"
                : requestedStatus;

        const now = new Date();
        const allowedFields = [
            "title", "category", "subCategory", "description", "location",
            "brand", "model", "year", "mileage", "engine", "condition", "type", "warranty",
            "contactNumber", "whatsappNumber", "companyName", "jobType",
            "petType", "gender", "breed", "age", "healthCondition", "vaccinated", "trained",
            "propertyType", "landSize", "houseSize", "bedrooms", "bathrooms", "shopSize",
            "parking", "purpose", "businessName",
        ];
        const payload = {};
        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                payload[field] = req.body[field];
            }
        }
        if (mongoose.connection.readyState === 1 && (payload.category || req.body.categoryId)) {
            const catResolution = await resolveCategoryAndSubCategory({
                category: payload.category,
                categoryId: req.body.categoryId,
                subCategory: payload.subCategory,
                subCategoryId: req.body.subCategoryId,
                isCustomSubCategory: req.body.isCustomSubCategory === "true" || req.body.isCustomSubCategory === true,
                requireActive: true,
            });
            if (catResolution.error) {
                return res.status(catResolution.statusCode || 400).json({ success: false, message: catResolution.error });
            }
            payload.category = catResolution.categorySlug;
            payload.categoryId = catResolution.categoryDoc._id;
            payload.subCategory = catResolution.subCategoryName;
            payload.subCategoryId = catResolution.subCategoryDoc?._id || null;
        }
        if (req.body.negotiable !== undefined) {
            payload.negotiable = req.body.negotiable === "true" || req.body.negotiable === true;
        }
        const isDigitalCreate =
            String(payload.category || "").trim().toLowerCase() === "digital-products-online-services";
        payload.instantDelivery =
            isDigitalCreate &&
            (req.body.instantDelivery === "true" || req.body.instantDelivery === true);
        if (req.body.salary !== undefined && req.body.salary !== "") {
            const sal = Number(req.body.salary);
            if (!Number.isFinite(sal) || sal < 0) {
                return res.status(400).json({ success: false, message: "Invalid salary value" });
            }
            payload.salary = String(sal);
        }
        if (req.body.price !== undefined && req.body.price !== "") {
            const priceVal = Number(req.body.price);
            if (!Number.isFinite(priceVal) || priceVal < 0) {
                return res.status(400).json({ success: false, message: "Invalid price value" });
            }
            payload.price = priceVal;
        }

        const ad = await Ad.create({
            ...payload,
            customAttributes,
            images: imagePaths.length > 0 ? imagePaths : Array.isArray(req.body.images) ? req.body.images : [],
            image: imagePaths[0] || req.body.image || null,
            status: targetStatus,
            approvedBy: targetStatus === "published" || targetStatus === "approved" ? req.admin._id : null,
            approvedAt: targetStatus === "published" || targetStatus === "approved" ? now : null,
            publishedAt: targetStatus === "published" ? now : null,
            moderationHistory: [
                {
                    action: "ADMIN_CREATED",
                    fromStatus: "",
                    toStatus: targetStatus,
                    note: "Created from Admin Panel",
                    actorType: "ADMIN",
                    actorId: req.admin._id,
                    actorName: req.admin.name,
                },
            ],
        });

        await ActivityLog.create({
            action: "AD_CREATED_BY_ADMIN",
            actorType: "ADMIN",
            admin: req.admin._id,
            ad: ad._id,
            description: `Admin created ad: ${ad.title || ad._id}`,
        }).catch(() => {});

        res.status(201).json({ success: true, message: "Advertisement created", ad });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || "Failed to create advertisement" });
    }
};

export const updateAdminAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const editableFields = [
            "title", "price", "category", "subCategory", "description", "location",
            "brand", "model", "year", "mileage", "engine", "condition", "type", "warranty",
            "contactNumber", "whatsappNumber", "companyName", "jobType", "salary",
            "propertyType", "landSize", "houseSize", "bedrooms", "bathrooms", "shopSize",
            "parking", "purpose", "businessName", "negotiable", "instantDelivery",
        ];

        const prevCategory = ad.category;
        const prevCategoryId = ad.categoryId;

        editableFields.forEach((field) => {
            if (req.body[field] !== undefined) {
                ad[field] = req.body[field];
            }
        });

        const hasCategoryUpdate =
            req.body.category !== undefined ||
            req.body.categoryId !== undefined ||
            req.body.subCategory !== undefined ||
            req.body.subCategoryId !== undefined;

        if (mongoose.connection.readyState === 1 && hasCategoryUpdate) {
            const catChanged =
                (req.body.category !== undefined && String(req.body.category).trim().toLowerCase() !== String(prevCategory || "").toLowerCase()) ||
                (req.body.categoryId !== undefined && String(req.body.categoryId || "") !== String(prevCategoryId || ""));

            const isCustomSub =
                req.body.isCustomSubCategory === "true" ||
                req.body.isCustomSubCategory === true ||
                (!catChanged &&
                    req.body.subCategory === undefined &&
                    Boolean(ad.subCategory) &&
                    !ad.subCategoryId);

            const catResolution = await resolveCategoryAndSubCategory({
                category: req.body.category !== undefined ? req.body.category : ad.category,
                categoryId:
                    req.body.categoryId !== undefined
                        ? req.body.categoryId
                        : catChanged || req.body.category !== undefined
                            ? undefined
                            : ad.categoryId,
                subCategory: req.body.subCategory !== undefined ? req.body.subCategory : (catChanged ? "" : ad.subCategory),
                subCategoryId:
                    req.body.subCategoryId !== undefined
                        ? req.body.subCategoryId
                        : catChanged || req.body.subCategory !== undefined
                            ? undefined
                            : ad.subCategoryId,
                isCustomSubCategory: isCustomSub,
                requireActive: catChanged,
            });
            if (catResolution.error) {
                return res.status(catResolution.statusCode || 400).json({ success: false, message: catResolution.error });
            }
            ad.category = catResolution.categorySlug;
            ad.categoryId = catResolution.categoryDoc._id;
            ad.subCategory = catResolution.subCategoryName;
            ad.subCategoryId = catResolution.subCategoryDoc?._id || null;
        }

        const isDigitalUpdated =
            String(ad.category || "").trim().toLowerCase() === "digital-products-online-services";
        if (!isDigitalUpdated) {
            ad.instantDelivery = false;
        } else if (req.body.instantDelivery !== undefined) {
            ad.instantDelivery =
                req.body.instantDelivery === "true" || req.body.instantDelivery === true;
        }

        if (req.body.customAttributes !== undefined) {
            if (typeof req.body.customAttributes === "string") {
                try {
                    ad.customAttributes = req.body.customAttributes.trim()
                        ? JSON.parse(req.body.customAttributes)
                        : {};
                } catch {
                    return res.status(400).json({ success: false, message: "Invalid customAttributes JSON" });
                }
            } else {
                ad.customAttributes = req.body.customAttributes;
            }
        }

        if (req.body.coordinates !== undefined) {
            let coords = req.body.coordinates;
            if (typeof coords === "string") {
                try {
                    coords = coords.trim() ? JSON.parse(coords) : null;
                } catch {
                    return res.status(400).json({ success: false, message: "Invalid coordinates JSON" });
                }
            }
            if (coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng))) {
                ad.coordinates = { lat: Number(coords.lat), lng: Number(coords.lng) };
                ad.coordinateSource = "verified";
            }
        }

        if (req.files?.length > 0) {
            const newImgs = req.files.map((f) => f.path);
            ad.images = [...(ad.images || []), ...newImgs];
            ad.image = ad.images[0] || null;
        }

        ad.moderationHistory.push({
            action: "EDITED_BY_ADMIN",
            fromStatus: ad.status,
            toStatus: ad.status,
            note: req.body.moderationNote || "Edited by administrator",
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });

        await ad.save();

        await ActivityLog.create({
            action: "AD_EDITED",
            actorType: "ADMIN",
            admin: req.admin._id,
            ad: ad._id,
            user: ad.user || null,
            description: `Advertisement edited: ${ad.title || ad._id}`,
        }).catch(() => {});

        res.json({ success: true, message: "Advertisement updated", ad });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || "Failed to update advertisement" });
    }
};

const isLatestSubmissionAnEdit = (ad) => {
    const history = Array.isArray(ad?.moderationHistory) ? ad.moderationHistory : [];
    for (let i = history.length - 1; i >= 0; i -= 1) {
        const act = String(history[i]?.action || "");
        if (
            [
                "EDITED_FOR_REVIEW",
                "EDITED_RESUBMITTED_FOR_REVIEW",
                "EDIT_SUBMITTED",
                "RESUBMITTED_FOR_REVIEW",
            ].includes(act)
        ) {
            return true;
        }
        if (
            [
                "SUBMITTED_FOR_REVIEW",
                "ADMIN_CREATED",
                "APPROVED_AND_PUBLISHED",
                "APPROVED_SCHEDULED",
                "PUBLISHED",
                "REJECTED",
                "CORRECTION_REQUESTED",
                "SUSPENDED",
                "REACTIVATED",
                "EDIT_REVISION_APPROVED",
                "EDIT_REVISION_REJECTED",
            ].includes(act)
        ) {
            return false;
        }
    }
    return ad?.status === "edit_pending";
};

const canQueryRevisionModel = (methodName) =>
    mongoose.connection.readyState === 1 || AdRevision[methodName] !== mongoose.Model[methodName];

export const approveAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const now = new Date();
        const publishNow = req.body?.publishNow !== false && req.body?.publishNow !== "false";
        const scheduledDate = req.body?.publishAt ? new Date(req.body.publishAt) : null;
        const isFutureSchedule = !publishNow && scheduledDate && scheduledDate > now;

        const fromStatus = ad.status;
        const isEdit = isLatestSubmissionAnEdit(ad);
        const toStatus = isFutureSchedule ? "approved" : "published";

        if (fromStatus === "edit_pending" && canQueryRevisionModel("findOne")) {
            const pendingRevision = await AdRevision.findOne({ ad: ad._id, status: "PENDING" })
                .sort({ createdAt: -1 })
                .catch(() => null);
            if (pendingRevision) {
                Object.assign(ad, pendingRevision.proposedData || {});
                pendingRevision.status = "APPROVED";
                pendingRevision.reviewedBy = req.admin._id;
                pendingRevision.reviewedAt = now;
                await pendingRevision.save().catch(() => {});
            }
        }

        ad.status = toStatus;
        ad.approvedBy = req.admin._id;
        ad.approvedAt = now;
        ad.rejectionReason = "";
        ad.correctionNote = "";
        if (isFutureSchedule) {
            ad.publishAt = scheduledDate;
        } else {
            ad.publishAt = null;
            ad.publishedAt = now;
        }

        if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
        ad.moderationHistory.push({
            action: isFutureSchedule ? "APPROVED_SCHEDULED" : "APPROVED_AND_PUBLISHED",
            fromStatus,
            toStatus,
            note: req.body?.note || (isFutureSchedule ? `Scheduled for ${scheduledDate.toISOString()}` : "Approved and published"),
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });

        await ad.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: isFutureSchedule ? "AD_APPROVED" : "AD_PUBLISHED",
                title: isEdit
                    ? isFutureSchedule
                        ? "Edited Advertisement Approved"
                        : "Edited Advertisement Published"
                    : isFutureSchedule
                        ? "Advertisement Approved"
                        : "Advertisement Published",
                message: isFutureSchedule
                    ? `Your ${isEdit ? "edited " : ""}ad "${ad.title || "Listing"}" was approved and scheduled to publish.`
                    : `Great news! Your ${isEdit ? "edited " : ""}ad "${ad.title || "Listing"}" is now live on WeligamaAds.lk`,
            }).catch(() => {});
        }

        await ActivityLog.create({
            action: "AD_APPROVED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            ad: ad._id,
            description: `Advertisement approved (${toStatus}): ${ad.title || ad._id}`,
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: toStatus,
            action: isFutureSchedule ? "approved" : "published",
            note: req.body?.note || "",
            publishAt: isFutureSchedule ? scheduledDate : null,
            isEdit,
        });

        res.json({ success: true, message: `Advertisement ${toStatus} successfully`, ad, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to approve advertisement" });
    }
};

export const publishAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const now = new Date();
        const fromStatus = ad.status;
        const isEdit = isLatestSubmissionAnEdit(ad);

        if (fromStatus === "edit_pending" && canQueryRevisionModel("findOne")) {
            const pendingRevision = await AdRevision.findOne({ ad: ad._id, status: "PENDING" })
                .sort({ createdAt: -1 })
                .catch(() => null);
            if (pendingRevision) {
                Object.assign(ad, pendingRevision.proposedData || {});
                pendingRevision.status = "APPROVED";
                pendingRevision.reviewedBy = req.admin._id;
                pendingRevision.reviewedAt = now;
                await pendingRevision.save().catch(() => {});
            }
        }

        ad.status = "published";
        ad.publishAt = null;
        ad.publishedAt = now;
        if (!ad.approvedBy) ad.approvedBy = req.admin._id;
        if (!ad.approvedAt) ad.approvedAt = now;

        if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
        ad.moderationHistory.push({
            action: "PUBLISHED",
            fromStatus,
            toStatus: "published",
            note: req.body?.note || "Published by administrator",
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });
        await ad.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: "AD_PUBLISHED",
                title: isEdit ? "Edited Advertisement Published" : "Advertisement Published",
                message: `Your ${isEdit ? "edited " : ""}ad "${ad.title || "Listing"}" is now published.`,
            }).catch(() => {});
        }

        await ActivityLog.create({
            action: "AD_PUBLISHED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            ad: ad._id,
            description: `Advertisement published: ${ad.title || ad._id}`,
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "published",
            action: "published",
            note: req.body?.note || "",
            isEdit,
        });

        res.json({ success: true, message: "Advertisement published", ad, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to publish advertisement" });
    }
};

export const rejectAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const reason = String(req.body?.reason || "").trim();
        if (!reason) {
            return res.status(400).json({ success: false, message: "Rejection reason is required" });
        }

        const fromStatus = ad.status;
        const isEdit = isLatestSubmissionAnEdit(ad);
        ad.status = "rejected";
        ad.rejectedBy = req.admin._id;
        ad.rejectedAt = new Date();
        ad.rejectionReason = reason;

        if (fromStatus === "edit_pending" && canQueryRevisionModel("updateMany")) {
            await AdRevision.updateMany(
                { ad: ad._id, status: "PENDING" },
                {
                    $set: {
                        status: "REJECTED",
                        rejectionReason: reason,
                        reviewedBy: req.admin._id,
                        reviewedAt: ad.rejectedAt,
                    },
                }
            ).catch(() => {});
        }

        if (req.body?.note) {
            if (!Array.isArray(ad.moderationNotes)) ad.moderationNotes = [];
            ad.moderationNotes.push({
                note: String(req.body.note).trim(),
                admin: req.admin._id,
                adminName: req.admin.name,
            });
        }

        if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
        ad.moderationHistory.push({
            action: "REJECTED",
            fromStatus,
            toStatus: "rejected",
            reason,
            note: req.body?.note || "",
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });
        await ad.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: "AD_REJECTED",
                title: isEdit ? "Edited Advertisement Rejected" : "Advertisement Rejected",
                message: `Your ${isEdit ? "edited " : ""}ad "${ad.title || "Listing"}" was rejected. Reason: ${reason}`,
            }).catch(() => {});
        }

        await ActivityLog.create({
            action: "AD_REJECTED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            ad: ad._id,
            description: `Advertisement rejected: ${ad.title || ad._id} (${reason})`,
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "rejected",
            action: "rejected",
            reason,
            isEdit,
        });

        res.json({ success: true, message: "Advertisement rejected", ad, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to reject advertisement" });
    }
};

export const requestCorrection = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const reason = String(req.body?.reason || req.body?.note || "").trim();
        if (!reason) {
            return res.status(400).json({ success: false, message: "Correction details are required" });
        }

        const fromStatus = ad.status;
        const isEdit = isLatestSubmissionAnEdit(ad);
        ad.status = "correction_requested";
        ad.correctionRequestedAt = new Date();
        ad.correctionNote = reason;

        if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
        ad.moderationHistory.push({
            action: "CORRECTION_REQUESTED",
            fromStatus,
            toStatus: "correction_requested",
            reason,
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });
        await ad.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: "AD_CORRECTION_REQUESTED",
                title: "Corrections Requested",
                message: `Please update your ${isEdit ? "edited " : ""}ad "${ad.title || "Listing"}": ${reason}`,
            }).catch(() => {});
        }

        await ActivityLog.create({
            action: "AD_CORRECTION_REQUESTED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            ad: ad._id,
            description: `Correction requested for ad "${ad.title || ad._id}": ${reason}`,
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "correction_requested",
            action: "correction_requested",
            reason,
            isEdit,
        });

        res.json({ success: true, message: "Correction requested from advertiser", ad, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to request correction" });
    }
};

export const suspendAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const reason = String(req.body?.reason || "Suspended by administrator").trim();
        const fromStatus = ad.status;
        const isEdit = isLatestSubmissionAnEdit(ad);

        ad.status = "suspended";
        ad.suspendedBy = req.admin._id;
        ad.suspendedAt = new Date();
        ad.suspensionReason = reason;

        if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
        ad.moderationHistory.push({
            action: "SUSPENDED",
            fromStatus,
            toStatus: "suspended",
            reason,
            note: req.body?.note || "",
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });
        await ad.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: "AD_SUSPENDED",
                title: "Advertisement Suspended",
                message: `Your ad "${ad.title || "Listing"}" was suspended. Reason: ${reason}`,
            }).catch(() => {});
        }

        await ActivityLog.create({
            action: "AD_SUSPENDED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            ad: ad._id,
            description: `Advertisement suspended: ${ad.title || ad._id}`,
            metadata: { reason },
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "suspended",
            action: "suspended",
            reason,
            isEdit,
        });

        res.json({ success: true, message: "Advertisement suspended", ad, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to suspend advertisement" });
    }
};

export const reactivateAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const fromStatus = ad.status;
        const isEdit = isLatestSubmissionAnEdit(ad);
        ad.status = "published";
        ad.suspendedBy = null;
        ad.suspendedAt = null;
        ad.suspensionReason = "";
        if (!ad.publishedAt) ad.publishedAt = new Date();

        if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
        ad.moderationHistory.push({
            action: "REACTIVATED",
            fromStatus,
            toStatus: "published",
            note: req.body?.note || "Reactivated by administrator",
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });
        await ad.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: "AD_REACTIVATED",
                title: "Advertisement Reactivated",
                message: `Your ad "${ad.title || "Listing"}" has been reactivated and is live again.`,
            }).catch(() => {});
        }

        await ActivityLog.create({
            action: "AD_REACTIVATED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            ad: ad._id,
            description: `Advertisement reactivated: ${ad.title || ad._id}`,
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "published",
            action: "reactivated",
            note: req.body?.note || "",
            isEdit,
        });

        res.json({ success: true, message: "Advertisement reactivated", ad, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to reactivate advertisement" });
    }
};

export const addModerationNote = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const note = String(req.body?.note || "").trim();
        if (!note) return res.status(400).json({ success: false, message: "Note content is required" });

        ad.moderationNotes.push({
            note,
            admin: req.admin._id,
            adminName: req.admin.name,
        });

        ad.moderationHistory.push({
            action: "INTERNAL_NOTE",
            fromStatus: ad.status,
            toStatus: ad.status,
            note,
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });

        await ad.save();

        res.json({ success: true, message: "Internal moderation note added", ad });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to add note" });
    }
};

export const bulkModerateAds = async (req, res) => {
    try {
        const { ids, action, reason } = req.body;
        if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || !action) {
            return res.status(400).json({ success: false, message: "Up to 100 valid ad IDs and an action are required" });
        }

        const actionPermissionMap = {
            approve: PERMISSIONS.APPROVE_ADS,
            reject: PERMISSIONS.REJECT_ADS,
            suspend: PERMISSIONS.SUSPEND_ADS,
            reactivate: PERMISSIONS.SUSPEND_ADS,
            delete: PERMISSIONS.DELETE_ADS,
        };

        const requiredPerm = actionPermissionMap[action];
        if (!requiredPerm) {
            return res.status(400).json({ success: false, message: "Invalid bulk action" });
        }

        if (!hasPermission(req.admin, requiredPerm)) {
            return res.status(403).json({
                success: false,
                message: `Access denied. Missing permission: ${requiredPerm}`,
            });
        }

        const invalidIds = ids.filter((id) => !mongoose.isValidObjectId(id));
        if (invalidIds.length > 0) {
            return res.status(400).json({ success: false, message: "One or more advertisement IDs are invalid" });
        }

        if (action === "reject" && !String(reason || "").trim()) {
            return res.status(400).json({ success: false, message: "Rejection reason is required" });
        }

        const now = new Date();
        let affected = 0;
        let smsSummary = { sent: 0, skipped: 0, failed: 0 };

        if (action === "delete") {
            const canQueryAds =
                mongoose.connection.readyState === 1 || Ad.find !== mongoose.Model.find;
            const adsToDelete = canQueryAds ? await Ad.find({ _id: { $in: ids } }).catch(() => []) : [];
            const delRes = await Ad.deleteMany({ _id: { $in: ids } });
            affected = delRes.deletedCount;
            if (Array.isArray(adsToDelete) && adsToDelete.length > 0) {
                const settled = await Promise.allSettled(
                    adsToDelete.map((adDoc) =>
                        notifyAdPosterOnStatusUpdate(adDoc, {
                            status: "deleted",
                            action: "deleted",
                            reason: String(reason || "").trim(),
                            isEdit: isLatestSubmissionAnEdit(adDoc),
                        })
                    )
                );
                for (const item of settled) {
                    if (item.status === "fulfilled" && item.value?.sent) {
                        smsSummary.sent += 1;
                    } else if (item.status === "fulfilled" && item.value?.skipped) {
                        smsSummary.skipped += 1;
                    } else {
                        smsSummary.failed += 1;
                    }
                }
            }
        } else {
            const statusMap = {
                approve: "published",
                reject: "rejected",
                suspend: "suspended",
                reactivate: "published",
            };
            const notificationMetaMap = {
                approve: {
                    type: "AD_PUBLISHED",
                    title: "Advertisement Published",
                    smsAction: "published",
                    buildMessage: (ad) => `Great news! Your ad "${ad.title || "Listing"}" is now live on WeligamaAds.lk`,
                },
                reactivate: {
                    type: "AD_REACTIVATED",
                    title: "Advertisement Reactivated",
                    smsAction: "reactivated",
                    buildMessage: (ad) => `Your ad "${ad.title || "Listing"}" has been reactivated and is live again.`,
                },
                reject: {
                    type: "AD_REJECTED",
                    title: "Advertisement Rejected",
                    smsAction: "rejected",
                    buildMessage: (ad) => `Your ad "${ad.title || "Listing"}" was rejected. Reason: ${ad.rejectionReason}`,
                },
                suspend: {
                    type: "AD_SUSPENDED",
                    title: "Advertisement Suspended",
                    smsAction: "suspended",
                    buildMessage: (ad) => `Your ad "${ad.title || "Listing"}" was suspended. Reason: ${ad.suspensionReason}`,
                },
            };

            const nextStatus = statusMap[action];
            const meta = notificationMetaMap[action];
            const ads = await Ad.find({ _id: { $in: ids } });
            const smsTasks = [];

            for (const ad of ads) {
                const fromStatus = ad.status;
                const isEdit = isLatestSubmissionAnEdit(ad);
                ad.status = nextStatus;
                if (action === "approve" || action === "reactivate") {
                    ad.approvedBy = req.admin._id;
                    ad.approvedAt = now;
                    ad.publishAt = null;
                    ad.publishedAt = ad.publishedAt || now;
                    ad.suspensionReason = "";
                    if (action === "approve") {
                        ad.rejectionReason = "";
                        ad.correctionNote = "";
                    }
                }
                if (action === "reject") {
                    ad.rejectedBy = req.admin._id;
                    ad.rejectedAt = now;
                    ad.rejectionReason = String(reason).trim();
                }
                if (action === "suspend") {
                    ad.suspendedBy = req.admin._id;
                    ad.suspendedAt = now;
                    ad.suspensionReason = String(reason || "Bulk suspended by admin").trim();
                }
                if (!Array.isArray(ad.moderationHistory)) ad.moderationHistory = [];
                ad.moderationHistory.push({
                    action: `BULK_${action.toUpperCase()}`,
                    fromStatus,
                    toStatus: nextStatus,
                    reason: reason || "",
                    actorType: "ADMIN",
                    actorId: req.admin._id,
                    actorName: req.admin.name,
                });
                await ad.save();
                affected += 1;

                if (ad.user && meta) {
                    await Notification.create({
                        user: ad.user,
                        ad: ad._id,
                        type: meta.type,
                        title: meta.title,
                        message: meta.buildMessage(ad),
                    }).catch(() => {});
                }

                if (meta) {
                    const effectiveReason =
                        action === "reject"
                            ? ad.rejectionReason
                            : action === "suspend"
                                ? ad.suspensionReason
                                : "";
                    smsTasks.push(
                        notifyAdPosterOnStatusUpdate(ad, {
                            status: nextStatus,
                            action: meta.smsAction,
                            reason: effectiveReason,
                            isEdit,
                        })
                    );
                }
            }

            if (smsTasks.length > 0) {
                const settled = await Promise.allSettled(smsTasks);
                for (const item of settled) {
                    if (item.status === "fulfilled" && item.value?.sent) {
                        smsSummary.sent += 1;
                    } else if (item.status === "fulfilled" && item.value?.skipped) {
                        smsSummary.skipped += 1;
                    } else {
                        smsSummary.failed += 1;
                    }
                }
            }
        }

        await ActivityLog.create({
            action: `BULK_AD_${action.toUpperCase()}`,
            actorType: "ADMIN",
            admin: req.admin._id,
            description: `Bulk ${action} applied to ${affected} advertisements`,
            metadata: { ids, reason: reason || "" },
        }).catch(() => {});

        res.json({ success: true, message: `Updated ${affected} advertisement(s)`, affected, smsSummary });
    } catch (error) {
        res.status(500).json({ success: false, message: "Bulk moderation failed" });
    }
};

export const deleteAd = async (req, res) => {
    try {
        const ad = await Ad.findByIdAndDelete(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Advertisement not found" });

        const isEdit = isLatestSubmissionAnEdit(ad);

        await ActivityLog.create({
            action: "AD_DELETED",
            actorType: "ADMIN",
            admin: req.admin._id,
            user: ad.user || null,
            description: `Advertisement deleted by admin: ${ad.title || ad._id}`,
        }).catch(() => {});

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "deleted",
            action: "deleted",
            isEdit,
        });

        res.json({ success: true, message: "Advertisement deleted permanently", smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete advertisement" });
    }
};

export const approveRevision = async (req, res) => {
    try {
        const revision = await AdRevision.findOne({ _id: req.params.revisionId, ad: req.params.id });
        if (!revision || revision.status !== "PENDING") {
            return res.status(404).json({ success: false, message: "Pending revision not found" });
        }

        const ad = await Ad.findById(req.params.id);
        if (!ad) return res.status(404).json({ success: false, message: "Ad not found" });

        Object.assign(ad, revision.proposedData);
        ad.status = "published";
        ad.moderationHistory.push({
            action: "EDIT_REVISION_APPROVED",
            fromStatus: "edit_pending",
            toStatus: "published",
            actorType: "ADMIN",
            actorId: req.admin._id,
            actorName: req.admin.name,
        });
        await ad.save();

        revision.status = "APPROVED";
        revision.reviewedBy = req.admin._id;
        revision.reviewedAt = new Date();
        await revision.save();

        if (ad.user) {
            await Notification.create({
                user: ad.user,
                ad: ad._id,
                type: "AD_PUBLISHED",
                title: "Advertisement Edit Approved",
                message: `Your edited ad "${ad.title || "Listing"}" has been approved and is now live.`,
            }).catch(() => {});
        }

        const smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
            status: "published",
            action: "revision_approved",
        });

        res.json({ success: true, message: "Edit revision approved", ad, revision, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to approve revision" });
    }
};

export const rejectRevision = async (req, res) => {
    try {
        const revision = await AdRevision.findOne({ _id: req.params.revisionId, ad: req.params.id });
        if (!revision || revision.status !== "PENDING") {
            return res.status(404).json({ success: false, message: "Pending revision not found" });
        }

        const reason = String(req.body?.reason || "").trim();
        const ad = await Ad.findById(req.params.id);
        if (ad) {
            ad.status = "published";
            ad.moderationHistory.push({
                action: "EDIT_REVISION_REJECTED",
                fromStatus: "edit_pending",
                toStatus: "published",
                reason,
                actorType: "ADMIN",
                actorId: req.admin._id,
                actorName: req.admin.name,
            });
            await ad.save();
        }

        revision.status = "REJECTED";
        revision.rejectionReason = reason;
        revision.reviewedBy = req.admin._id;
        revision.reviewedAt = new Date();
        await revision.save();

        let smsNotification = null;
        if (ad) {
            if (ad.user) {
                await Notification.create({
                    user: ad.user,
                    ad: ad._id,
                    type: "SYSTEM",
                    title: "Advertisement Edit Not Approved",
                    message: reason
                        ? `Your recent edit request for "${ad.title || "Listing"}" was not approved. Reason: ${reason}`
                        : `Your recent edit request for "${ad.title || "Listing"}" was not approved. Your previous listing remains live.`,
                }).catch(() => {});
            }
            smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
                status: ad.status,
                action: "revision_rejected",
                reason,
            });
        }

        res.json({ success: true, message: "Edit revision rejected", ad, revision, smsNotification });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to reject revision" });
    }
};

// ========================================
// REPORTS
// ========================================

export const getReports = async (req, res) => {
    try {
        const { status } = req.query;
        const filter = status ? { status } : {};

        const reports = await Report.find(filter)
            .populate("ad", "title category subCategory location price status images")
            .populate("reporterUser", "firstName lastName phone")
            .populate("resolvedBy", "name email")
            .sort({ createdAt: -1 })
            .lean();

        res.json({ success: true, reports });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load reports" });
    }
};

export const resolveReport = async (req, res) => {
    try {
        const report = await Report.findById(req.params.id);
        if (!report) return res.status(404).json({ success: false, message: "Report not found" });

        const { status = "RESOLVED", resolutionNote = "", suspendAd: shouldSuspend = false } = req.body;
        report.status = ["OPEN", "UNDER_REVIEW", "RESOLVED", "DISMISSED"].includes(status) ? status : "RESOLVED";
        report.resolutionNote = resolutionNote.trim();
        report.resolvedBy = req.admin._id;
        report.resolvedAt = new Date();
        await report.save();

        let smsNotification = null;
        if (shouldSuspend && hasPermission(req.admin, PERMISSIONS.SUSPEND_ADS) && report.ad) {
            const ad = await Ad.findById(report.ad);
            if (ad) {
                const prev = ad.status;
                ad.status = "suspended";
                ad.suspendedBy = req.admin._id;
                ad.suspendedAt = new Date();
                ad.suspensionReason = resolutionNote || `Suspended due to report: ${report.reason}`;
                ad.moderationHistory.push({
                    action: "SUSPENDED_FROM_REPORT",
                    fromStatus: prev,
                    toStatus: "suspended",
                    reason: ad.suspensionReason,
                    actorType: "ADMIN",
                    actorId: req.admin._id,
                    actorName: req.admin.name,
                });
                await ad.save();

                if (ad.user) {
                    await Notification.create({
                        user: ad.user,
                        ad: ad._id,
                        type: "AD_SUSPENDED",
                        title: "Advertisement Suspended",
                        message: `Your ad "${ad.title || "Listing"}" was suspended. Reason: ${ad.suspensionReason}`,
                    }).catch(() => {});
                }

                smsNotification = await notifyAdPosterOnStatusUpdate(ad, {
                    status: "suspended",
                    action: "suspended",
                    reason: ad.suspensionReason,
                });
            }
        }

        await ActivityLog.create({
            action: "REPORT_RESOLVED",
            actorType: "ADMIN",
            admin: req.admin._id,
            ad: report.ad,
            description: `Report marked ${report.status}${shouldSuspend ? " & ad suspended" : ""}`,
        }).catch(() => {});

        res.json({ success: true, message: "Report updated", report, ...(smsNotification ? { smsNotification } : {}) });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to update report" });
    }
};

// ========================================
// SETTINGS & CONTACT INBOX
// ========================================

export const getSettings = async (req, res) => {
    try {
        const settings = await Setting.findOneAndUpdate(
            { key: "platform_settings" },
            {
                $setOnInsert: {
                    key: "platform_settings",
                    smsAdminOnNewUser: false,
                    smsUserOnModeration: true,
                    smsUserOnModerationInitialized: true,
                    requireApprovalForEdits: true,
                    requireApprovalForEditsInitialized: true,
                },
            },
            { upsert: true, returnDocument: "after" }
        );
        if (settings) {
            let dirty = false;
            if (settings.smsUserOnModerationInitialized !== true) {
                settings.smsUserOnModeration = true;
                settings.smsUserOnModerationInitialized = true;
                dirty = true;
            }
            if (settings.requireApprovalForEditsInitialized !== true) {
                settings.requireApprovalForEdits = true;
                settings.requireApprovalForEditsInitialized = true;
                dirty = true;
            }
            if (dirty) {
                await settings.save();
            }
        }
        res.json({ success: true, settings });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load settings" });
    }
};

export const updateSettings = async (req, res) => {
    try {
        const allowed = [
            "siteName", "tagline", "supportPhone", "supportEmail", "whatsappSupport",
            "smsAdminOnNewAd", "smsAdminOnNewUser", "smsUserOnModeration", "requireApprovalForEdits",
            "autoPublishApprovedAds", "autoApproveLegacyPending",
            "mapDefaultLat", "mapDefaultLng", "mapDefaultZoom",
        ];
        const update = {};
        allowed.forEach((field) => {
            if (req.body[field] !== undefined) {
                update[field] = req.body[field];
            }
        });
        if (req.body.smsAdminOnNewUser !== undefined) {
            update.smsAdminOnNewUser = Boolean(req.body.smsAdminOnNewUser);
        }
        if (req.body.smsUserOnModeration !== undefined) {
            update.smsUserOnModeration = Boolean(req.body.smsUserOnModeration);
            update.smsUserOnModerationInitialized = true;
        }
        if (req.body.requireApprovalForEdits !== undefined) {
            update.requireApprovalForEdits = Boolean(req.body.requireApprovalForEdits);
            update.requireApprovalForEditsInitialized = true;
        }

        const settings = await Setting.findOneAndUpdate(
            { key: "platform_settings" },
            { $set: update },
            { upsert: true, returnDocument: "after" }
        );

        await ActivityLog.create({
            action: "SETTINGS_UPDATED",
            actorType: "ADMIN",
            admin: req.admin._id,
            description: "Platform settings updated",
            metadata: update,
        }).catch(() => {});

        res.json({ success: true, message: "Settings updated successfully", settings });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to update settings" });
    }
};

export const getContactMessages = async (req, res) => {
    try {
        const messages = await ContactMessage.find().sort({ createdAt: -1 }).lean();
        res.json({ success: true, messages });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load messages" });
    }
};

export const deleteContactMessage = async (req, res) => {
    try {
        await ContactMessage.findByIdAndDelete(req.params.id);
        res.json({ success: true, message: "Contact message deleted" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete message" });
    }
};
