import User from "../models/User.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { sendOtpSMS } from "../utils/sendOtp.js";

// 🔥 SEND OTP
export const sendOtp = async (req, res) => {
    try {
        const { phone, type } = req.body;

        if (!phone) {
            return res.json({
                success: false,
                message: "Phone number required"
            });
        }

        // 🔥 NORMALIZE PHONE (ALWAYS STORE AS 07XXXXXXXX)
        let formattedPhone = phone.trim();

        if (formattedPhone.startsWith("94")) {
            formattedPhone = "0" + formattedPhone.slice(2);
        }

        // 🔥 CHECK EXISTING USER CORRECTLY
        const existingUser = await User.findOne({ phone: formattedPhone });

        // 🔥 SIGNUP BLOCK
        if (type === "signup" && existingUser && existingUser.password) {
            return res.json({
                success: false,
                message: "Number already registered. Please login."
            });
        }

// 🔥 RESET PASSWORD BLOCK
        if (type === "reset" && !existingUser) {
            return res.json({
                success: false,
                message: "User not found"
            });
        }

        // ✅ GENERATE OTP
        const otp = Math.floor(1000 + Math.random() * 9000).toString();

        const otpExpires = new Date(Date.now() + 5 * 60 * 1000);

        let user = existingUser;

        if (!user) {
            user = new User({ phone: formattedPhone });
        }

        user.phone = formattedPhone; // 🔥 ensure consistent storage
        user.otp = otp;
        user.otpExpires = otpExpires;

        await user.save();

        // 🔥 SEND OTP (DO NOT HIDE ERROR)
        await sendOtpSMS(formattedPhone, otp);

        console.log("OTP:", otp);

        return res.json({
            success: true,
            message: "OTP sent successfully"
        });

    } catch (error) {
        console.error("SEND OTP ERROR:", error.message);

        return res.status(500).json({
            success: false,
            message: error.message || "SMS failed"
        });
    }
};

// 🔥 VERIFY OTP

export const verifyOtp = async (req, res) => {
    try {
        const { phone, otp, type } = req.body;

        const user = await User.findOne({ phone });

        if (!user) {
            return res.status(400).json({ message: "User not found" });
        }

        // ❌ OTP WRONG
        if (user.otp !== otp) {
            return res.status(400).json({ message: "Invalid OTP" });
        }

        // ❌ OTP EXPIRED
        if (user.otpExpires < new Date()) {
            return res.status(400).json({ message: "OTP expired" });
        }

        // 🔥 CHECK IF ALREADY REGISTERED
        // 🔥 BLOCK ONLY FOR SIGNUP
        if (type === "signup" && user.password) {
            return res.status(400).json({
                message: "User already exists"
            });
        }

        // ✅ OTP VALID
        return res.status(200).json({
            message: "OTP verified"
        });

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// 🔥 REGISTER
export const registerUser = async (req, res) => {
    const { firstName, lastName, phone, password } = req.body;

    // 🔥 CHECK IF PHONE EXISTS
    const existingUser = await User.findOne({ phone });

    if (existingUser && existingUser.password) {
        return res.status(400).json({
            message: "Phone number already registered",
        });
    }

    const user = await User.findOne({ phone });

    if (!user) {
        return res.status(400).json({ message: "Send OTP first" });
    }

    const hashed = await bcrypt.hash(password, 10);

    user.firstName = firstName;
    user.lastName = lastName;
    user.password = hashed;

    await user.save();

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET)

    res.json({ token, user });
};

// 🔥 LOGIN
export const loginUser = async (req, res) => {
    const { phone, password } = req.body;

    const user = await User.findOne({ phone });

    if (!user) {
        return res.status(400).json({ message: "User not found" });
    }

    // 🔥 ADD THIS CHECK
    if (!user.password) {
        return res.status(400).json({
            message: "Account not completed. Please signup first.",
        });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
        return res.status(400).json({ message: "Invalid password" });
    }

    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET)

    res.json({ token, user });
};


export const resetPassword = async (req, res) => {
    const { phone, password } = req.body;

    const user = await User.findOne({ phone });

    if (!user) {
        return res.status(400).json({ message: "User not found" });
    }

    const hashed = await bcrypt.hash(password, 10);

    user.password = hashed;
    await user.save();

    res.json({ message: "Password updated" });
};

export const getProfile = async (req, res) => {
    try {
        const user = await User.findById(req.user.id).select("-password");

        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        res.json(user);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const updateProfile = async (req, res) => {
    const { firstName, lastName, phone } = req.body;

    const user = await User.findById(req.user.id);

    if (!user) {
        return res.status(404).json({ message: "User not found" });
    }

    // 🔥 CHECK PHONE DUPLICATE
    if (phone && phone !== user.phone) {
        const existing = await User.findOne({ phone });

        if (existing) {
            return res.status(400).json({
                message: "Phone number already in use",
            });
        }

        user.phone = phone;
    }

    user.firstName = firstName;
    user.lastName = lastName;

    await user.save();

    res.json(user);
};