import jwt from "jsonwebtoken";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import { resolveAdminPermissions } from "../config/permissions.js";

const ADMIN_USER_ROLES = ["SUPER_ADMIN", "ADMIN", "MODERATOR", "AD_MANAGER"];

export const adminProtect = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                message: "Admin authentication required",
            });
        }

        if (!process.env.JWT_SECRET) {
            return res.status(500).json({
                success: false,
                message: "Server authentication configuration error",
            });
        }

        const token = authHeader.split(" ")[1];
        const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"] });

        let admin = null;

        if (decoded.type === "ADMIN") {
            admin = await Admin.findById(decoded.id).select("-password");
            if (!admin) {
                return res.status(401).json({
                    success: false,
                    message: "Admin account not found",
                });
            }

            if (admin.status !== "ACTIVE") {
                return res.status(403).json({
                    success: false,
                    message: "Admin account is deactivated",
                });
            }

            if (Number(decoded.tokenVersion || 0) !== Number(admin.tokenVersion || 0)) {
                return res.status(401).json({
                    success: false,
                    message: "Admin session expired. Please login again.",
                    sessionInvalidated: true,
                });
            }
        } else if (!decoded.type && decoded.id && process.env.ADMIN_2FA_ENABLED === "false") {
            // Backward compatibility for legacy User account elevated to admin role (only when 2FA is explicitly disabled)
            const legacyUser = await User.findById(decoded.id).select("-password");
            if (legacyUser && ADMIN_USER_ROLES.includes(String(legacyUser.role || "").toUpperCase())) {
                if (legacyUser.status === "SUSPENDED") {
                    return res.status(403).json({
                        success: false,
                        message: "Account is suspended",
                    });
                }
                admin = {
                    _id: legacyUser._id,
                    name: legacyUser.name || legacyUser.firstName || "Admin",
                    email: legacyUser.email || "",
                    phone: legacyUser.phone,
                    mobile: legacyUser.phone,
                    role: String(legacyUser.role).toUpperCase(),
                    status: "ACTIVE",
                    permissions: [],
                    useCustomPermissions: false,
                    isLegacyUserAdmin: true,
                };
            }
        }

        if (!admin) {
            return res.status(401).json({
                success: false,
                message: "Invalid admin authentication",
            });
        }

        req.admin = admin;
        req.adminPermissions = resolveAdminPermissions(admin);
        next();
    } catch (error) {
        console.error("Admin middleware error:", error.message);

        if (error.name === "TokenExpiredError") {
            return res.status(401).json({
                success: false,
                message: "Admin token has expired",
                sessionInvalidated: true,
            });
        }

        return res.status(401).json({
            success: false,
            message: "Invalid admin token",
            sessionInvalidated: true,
        });
    }
};

export const requirePermission = (...requiredPermissions) => {
    return (req, res, next) => {
        if (!req.admin) {
            return res.status(401).json({
                success: false,
                message: "Admin authentication required",
            });
        }

        if (String(req.admin.role || "").toUpperCase() === "SUPER_ADMIN") {
            return next();
        }

        const perms = req.adminPermissions || resolveAdminPermissions(req.admin);
        const missing = requiredPermissions.filter((perm) => !perms.includes(perm));

        if (missing.length > 0) {
            return res.status(403).json({
                success: false,
                message: `Access denied. Missing required permission: ${missing.join(", ")}`,
                missingPermissions: missing,
            });
        }

        next();
    };
};

export const requireAnyPermission = (...candidatePermissions) => {
    return (req, res, next) => {
        if (!req.admin) {
            return res.status(401).json({
                success: false,
                message: "Admin authentication required",
            });
        }

        if (String(req.admin.role || "").toUpperCase() === "SUPER_ADMIN") {
            return next();
        }

        const perms = req.adminPermissions || resolveAdminPermissions(req.admin);
        const allowed = candidatePermissions.some((perm) => perms.includes(perm));

        if (!allowed) {
            return res.status(403).json({
                success: false,
                message: `Access denied. Requires one of: ${candidatePermissions.join(", ")}`,
            });
        }

        next();
    };
};
