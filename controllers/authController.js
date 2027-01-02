import crypto from "crypto";
import User from "../models/User.js";
import Ad from "../models/Ad.js";
import OTP from "../models/OTP.js";
import ActivityLog from "../models/ActivityLog.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { sendOtpSMS } from "../utils/sendOtp.js";
import { normalizeMobile, notifyAllActiveAdminsNewUser } from "../utils/smsService.js";

const generateOtpCode = () => crypto.randomInt(1000, 10000).toString();
const hashOTP = (otp) => crypto.createHash("sha256").update(String(otp)).digest("hex");

const resolveOtpPurpose = (type) => {
    const t = String(type || "").toLowerCase().trim();
    if (t === "reset" || t === "password_reset") return "PASSWORD_RESET";
    if (t === "change-mobile" || t === "change_mobile") return "CHANGE_MOBILE";
    return "REGISTRATION";
};

const normalizeLocalPhone = (phone) => {
    let formattedPhone = String(phone || "").replace(/[\s\-()]+/g, "").trim();
    if (formattedPhone.startsWith("+94")) {
        formattedPhone = "0" + formattedPhone.slice(3);
    } else if (formattedPhone.startsWith("94") && formattedPhone.length === 11) {
        formattedPhone = "0" + formattedPhone.slice(2);
    }
    return formattedPhone;
};

const sanitizeUser = (userDoc) => {
    const obj = typeof userDoc.toObject === "function" ? userDoc.toObject() : { ...userDoc };
    delete obj.password;
    delete obj.otp;
    delete obj.otpExpires;
    return obj;
};

const signUserToken = (userOrId) => {
    if (!process.env.JWT_SECRET) {
        throw new Error("Server authentication configuration error");
    }
    const id = typeof userOrId === "object" && userOrId !== null ? userOrId._id : userOrId;
    const tokenVersion =
        typeof userOrId === "object" && userOrId !== null ? Number(userOrId.tokenVersion || 0) : 0;
    return jwt.sign({ id, type: "USER", tokenVersion }, process.env.JWT_SECRET, {
        algorithm: "HS256",
        expiresIn: process.env.USER_JWT_EXPIRES_IN || "7d",
    });
};

// SEND OTP
export const sendOtp = async (req, res) => {
    try {
        const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
        const type = typeof req.body?.type === "string" ? req.body.type.trim() : "signup";

        if (!rawPhone) {
            return res.status(400).json({
                success: false,
                message: "Phone number required",
            });
        }

        let canonicalMobile;
        try {
            canonicalMobile = normalizeMobile(rawPhone);
        } catch {
            return res.status(400).json({
                success: false,
                message: "Please enter a valid Sri Lankan mobile number (e.g. 07XXXXXXXX).",
            });
        }

        const formattedPhone = normalizeLocalPhone(rawPhone);
        const existingUser = await User.findOne({
            $or: [{ phone: formattedPhone }, { phone: canonicalMobile }],
        });

        const purpose = resolveOtpPurpose(type);

        if (purpose === "REGISTRATION" && existingUser && existingUser.password) {
            return res.status(409).json({
                success: false,
                message: "Number already registered. Please login.",
            });
        }

        if (purpose === "CHANGE_MOBILE" && existingUser) {
            return res.status(409).json({
                success: false,
                message: "Phone number already in use.",
            });
        }

        if (purpose === "PASSWORD_RESET" && !existingUser) {
            return res.status(404).json({
                success: false,
                message: "User not found",
            });
        }

        const recent = await OTP.findOne({
            mobile: canonicalMobile,
            purpose,
            createdAt: { $gt: new Date(Date.now() - 60 * 1000) },
        });
        if (recent) {
            const elapsed = Math.floor((Date.now() - new Date(recent.createdAt).getTime()) / 1000);
            const remaining = Math.max(1, 60 - elapsed);
            return res.status(429).json({
                success: false,
                message: `Please wait ${remaining} seconds before requesting another OTP.`,
            });
        }

        await OTP.deleteMany({ mobile: canonicalMobile, purpose });

        const otp = generateOtpCode();
        await OTP.create({
            mobile: canonicalMobile,
            otpHash: hashOTP(otp),
            purpose,
            expiresAt: new Date(Date.now() + 5 * 60 * 1000),
            verified: false,
        });

        await sendOtpSMS(formattedPhone, otp);

        return res.json({
            success: true,
            message: "OTP sent successfully",
        });
    } catch (error) {
        console.error("SEND OTP ERROR:", error.message);

        return res.status(500).json({
            success: false,
            message: error.message || "SMS failed",
        });
    }
};

// VERIFY OTP
export const verifyOtp = async (req, res) => {
    try {
        const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
        const rawOtp = typeof req.body?.otp === "string" || typeof req.body?.otp === "number"
            ? String(req.body.otp).trim()
            : "";
        const type = typeof req.body?.type === "string" ? req.body.type.trim() : "signup";

        if (!rawPhone || !rawOtp) {
            return res.status(400).json({ success: false, message: "Phone number and OTP are required" });
        }

        let canonicalMobile;
        try {
            canonicalMobile = normalizeMobile(rawPhone);
        } catch {
            return res.status(400).json({ success: false, message: "Invalid phone number" });
        }

        const formattedPhone = normalizeLocalPhone(rawPhone);
        const purpose = resolveOtpPurpose(type);

        if (purpose === "REGISTRATION") {
            const existingCompleted = await User.findOne({
                $or: [{ phone: formattedPhone }, { phone: canonicalMobile }],
                password: { $exists: true, $nin: [null, ""] },
            }).select("_id");
            if (existingCompleted) {
                return res.status(400).json({
                    success: false,
                    message: "User already exists",
                });
            }
        }

        const otpRecord = await OTP.findOne({
            mobile: canonicalMobile,
            purpose,
        }).sort({ createdAt: -1 });

        if (!otpRecord || otpRecord.expiresAt < new Date()) {
            if (otpRecord) await OTP.deleteOne({ _id: otpRecord._id });
            return res.status(400).json({ success: false, message: "OTP expired" });
        }

        if (otpRecord.attempts >= 5) {
            await OTP.deleteOne({ _id: otpRecord._id });
            return res.status(429).json({
                success: false,
                message: "Too many invalid attempts. Request a new OTP.",
            });
        }

        if (hashOTP(rawOtp) !== otpRecord.otpHash) {
            otpRecord.attempts += 1;
            await otpRecord.save();
            return res.status(400).json({ success: false, message: "Invalid OTP" });
        }

        otpRecord.verified = true;
        await otpRecord.save();

        return res.status(200).json({
            success: true,
            message: "OTP verified",
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// REGISTER
export const registerUser = async (req, res) => {
    try {
        const firstName = typeof req.body?.firstName === "string" ? req.body.firstName.trim() : "";
        const lastName = typeof req.body?.lastName === "string" ? req.body.lastName.trim() : "";
        const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
        const password = typeof req.body?.password === "string" ? req.body.password : "";
        const accountType = req.body?.accountType === "business" ? "business" : "individual";
        const businessName = typeof req.body?.businessName === "string" ? req.body.businessName.trim() : "";
        const area = typeof req.body?.area === "string" ? req.body.area.trim() : "";

        if (!firstName || !lastName || !rawPhone || !password) {
            return res.status(400).json({
                success: false,
                message: "First name, last name, mobile number, and password are required",
            });
        }

        if (password.length < 6) {
            return res.status(400).json({
                success: false,
                message: "Password must be at least 6 characters",
            });
        }

        let canonicalMobile;
        try {
            canonicalMobile = normalizeMobile(rawPhone);
        } catch {
            return res.status(400).json({ success: false, message: "Invalid Sri Lankan phone number" });
        }

        const formattedPhone = normalizeLocalPhone(rawPhone);

        const existingUser = await User.findOne({
            $or: [{ phone: formattedPhone }, { phone: canonicalMobile }],
        });

        if (existingUser && existingUser.password) {
            return res.status(409).json({
                success: false,
                message: "Phone number already registered",
            });
        }

        const verifiedOtp = await OTP.findOne({
            mobile: canonicalMobile,
            purpose: "REGISTRATION",
            verified: true,
            expiresAt: { $gt: new Date() },
        }).sort({ createdAt: -1 });

        if (!verifiedOtp) {
            return res.status(400).json({
                success: false,
                message: "Please verify your mobile number via OTP first",
            });
        }

        const hashed = await bcrypt.hash(password, 12);

        const user = existingUser || new User({ phone: formattedPhone });
        user.phone = formattedPhone;
        user.firstName = firstName;
        user.lastName = lastName;
        user.password = hashed;
        user.accountType = accountType;
        if (businessName) user.businessName = businessName;
        if (area) user.area = area;
        user.status = "ACTIVE";
        user.lastLoginAt = new Date();
        user.otp = undefined;
        user.otpExpires = undefined;

        await user.save();
        await OTP.deleteOne({ _id: verifiedOtp._id });

        await ActivityLog.create({
            action: "USER_REGISTERED",
            actorType: "USER",
            user: user._id,
            description: `New user registered: ${firstName} ${lastName} (${user.phone})`,
        }).catch(() => {});

        await notifyAllActiveAdminsNewUser(user);

        const token = signUserToken(user);

        res.status(201).json({ token, user: sanitizeUser(user) });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Phone number already registered" });
        }
        res.status(500).json({ success: false, message: error.message });
    }
};

// LOGIN
export const loginUser = async (req, res) => {
    try {
        const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
        const password = typeof req.body?.password === "string" ? req.body.password : "";

        if (!rawPhone || !password) {
            return res.status(400).json({ success: false, message: "Phone number and password are required" });
        }

        const formattedPhone = normalizeLocalPhone(rawPhone);

        const user = await User.findOne({
            $or: [{ phone: rawPhone }, { phone: formattedPhone }],
        });

        if (!user || !user.password) {
            return res.status(401).json({ success: false, message: "Invalid phone number or password" });
        }

        if (user.status === "SUSPENDED") {
            return res.status(403).json({
                success: false,
                message: user.suspendedReason
                    ? `Your account has been suspended: ${user.suspendedReason}`
                    : "Your account has been suspended. Please contact support.",
            });
        }

        const isMatch = await bcrypt.compare(password, user.password);

        if (!isMatch) {
            return res.status(401).json({ success: false, message: "Invalid phone number or password" });
        }

        user.lastLoginAt = new Date();
        await user.save();

        await ActivityLog.create({
            action: "USER_LOGIN",
            actorType: "USER",
            user: user._id,
            description: `User logged in: ${user.firstName || ""} ${user.lastName || ""} (${user.phone})`.trim(),
        }).catch(() => {});

        const token = signUserToken(user);

        res.json({ token, user: sanitizeUser(user) });
    } catch (error) {
        res.status(500).json({ success: false, message: "Login failed" });
    }
};

// RESET PASSWORD (Requires verified PASSWORD_RESET OTP)
export const resetPassword = async (req, res) => {
    try {
        const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";
        const password = typeof req.body?.password === "string" ? req.body.password : "";

        if (!rawPhone || password.length < 6) {
            return res.status(400).json({
                success: false,
                message: "Registered phone number and a 6+ character password are required",
            });
        }

        let canonicalMobile;
        try {
            canonicalMobile = normalizeMobile(rawPhone);
        } catch {
            return res.status(400).json({ success: false, message: "Invalid phone number" });
        }

        const formattedPhone = normalizeLocalPhone(rawPhone);

        const user = await User.findOne({
            $or: [{ phone: rawPhone }, { phone: formattedPhone }, { phone: canonicalMobile }],
        });

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        if (user.status === "SUSPENDED") {
            return res.status(403).json({ success: false, message: "Suspended accounts cannot reset password" });
        }

        const verifiedOtp = await OTP.findOne({
            mobile: canonicalMobile,
            purpose: "PASSWORD_RESET",
            verified: true,
            expiresAt: { $gt: new Date() },
        }).sort({ createdAt: -1 });

        if (!verifiedOtp) {
            return res.status(403).json({
                success: false,
                message: "Verify your OTP code before resetting your password",
            });
        }

        user.password = await bcrypt.hash(password, 12);
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
        user.otp = undefined;
        user.otpExpires = undefined;
        await user.save();
        await OTP.deleteOne({ _id: verifiedOtp._id });

        await ActivityLog.create({
            action: "USER_PASSWORD_RESET",
            actorType: "USER",
            user: user._id,
            description: `User reset password: ${user.phone}`,
        }).catch(() => {});

        res.json({ success: true, message: "Password updated" });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

export const getProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select("-password -otp -otpExpires");

        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        res.json(user);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const updateProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user.id);

        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const firstName = typeof req.body?.firstName === "string" ? req.body.firstName.trim() : undefined;
        const lastName = typeof req.body?.lastName === "string" ? req.body.lastName.trim() : undefined;
        const rawPhone = typeof req.body?.phone === "string" ? req.body.phone.trim() : undefined;
        const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : undefined;
        const area = typeof req.body?.area === "string" ? req.body.area.trim() : undefined;
        const accountType = req.body?.accountType;
        const businessName =
            typeof req.body?.businessName === "string" ? req.body.businessName.trim() : undefined;
        const businessDescription =
            typeof req.body?.businessDescription === "string"
                ? req.body.businessDescription.trim()
                : undefined;

        if (rawPhone && normalizeLocalPhone(rawPhone) !== normalizeLocalPhone(user.phone)) {
            let canonicalMobile;
            try {
                canonicalMobile = normalizeMobile(rawPhone);
            } catch {
                return res.status(400).json({ message: "Please provide a valid Sri Lankan mobile number" });
            }
            const nextPhone = normalizeLocalPhone(rawPhone);

            const verifiedOtp = await OTP.findOne({
                mobile: canonicalMobile,
                purpose: "CHANGE_MOBILE",
                verified: true,
                expiresAt: { $gt: new Date() },
            }).sort({ createdAt: -1 });

            if (!verifiedOtp) {
                return res.status(400).json({
                    message: "Please verify your new mobile number with OTP first",
                });
            }

            const existing = await User.findOne({
                _id: { $ne: user._id },
                $or: [{ phone: nextPhone }, { phone: canonicalMobile }],
            });
            if (existing) {
                return res.status(409).json({
                    message: "Phone number already in use",
                });
            }
            user.phone = nextPhone;
            await OTP.deleteOne({ _id: verifiedOtp._id });
        }

        if (firstName !== undefined) user.firstName = firstName;
        if (lastName !== undefined) user.lastName = lastName;
        if (email !== undefined) {
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
                return res.status(400).json({ message: "Please enter a valid email address" });
            }
            user.email = email;
        }
        if (area !== undefined) user.area = area;
        if (accountType === "individual" || accountType === "business") {
            user.accountType = accountType;
        }
        if (businessName !== undefined) user.businessName = businessName;
        if (businessDescription !== undefined) user.businessDescription = businessDescription;

        await user.save();

        res.json(sanitizeUser(user));
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const getPublicSellerProfile = async (req, res) => {
    try {
        const user = await User.findById(req.params.id).select(
            "firstName lastName phone area accountType businessName businessDescription profileImage status createdAt"
        );

        if (!user || user.status === "SUSPENDED") {
            return res.status(404).json({ success: false, message: "Advertiser not found" });
        }

        const activeAdsCount = await Ad.countDocuments({
            user: user._id,
            status: { $in: ["approved", "published", "edit_pending"] },
        });

        res.json({
            success: true,
            user,
            activeAdsCount,
        });
    } catch (error) {
        if (error.name === "CastError") {
            return res.status(404).json({ success: false, message: "Advertiser not found" });
        }
        res.status(500).json({ success: false, message: error.message });
    }
};
