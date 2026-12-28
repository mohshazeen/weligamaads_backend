import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Admin from "../models/Admin.js";
import { resolveAdminPermissions } from "../config/permissions.js";

export const protect = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return res.status(401).json({ message: "No token" });
        }

        const token = authHeader.split(" ")[1];
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        const user = await User.findById(decoded.id).select("-password");

        if (!user) {
            return res.status(401).json({ message: "User not found" });
        }

        if (user.status === "SUSPENDED") {
            return res.status(403).json({ message: "Your account has been suspended" });
        }

        req.user = user;
        next();
    } catch (error) {
        console.error("AUTH ERROR:", error.message);
        res.status(401).json({ message: "Invalid token" });
    }
};

export const optionalProtect = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith("Bearer ")) {
            return next();
        }

        const token = authHeader.split(" ")[1];
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        if (decoded.type === "ADMIN") {
            const admin = await Admin.findById(decoded.id).select("-password");
            if (admin && admin.status === "ACTIVE" && Number(decoded.tokenVersion || 0) === Number(admin.tokenVersion || 0)) {
                req.admin = admin;
                req.adminPermissions = resolveAdminPermissions(admin);
            }
        } else if (decoded.id) {
            const user = await User.findById(decoded.id).select("-password");
            if (user && user.status !== "SUSPENDED") {
                req.user = user;
            }
        }
    } catch {
        // Public route fallback
    }
    next();
};
