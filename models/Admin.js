import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { ADMIN_ROLES, ROLE_DEFAULT_PERMISSIONS } from "../config/permissions.js";

const adminSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
            maxlength: 100,
        },
        email: {
            type: String,
            required: false,
            unique: true,
            sparse: true,
            lowercase: true,
            trim: true,
        },
        phone: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            index: true,
        },
        mobile: {
            type: String,
            trim: true,
            default: "",
        },
        password: {
            type: String,
            required: true,
            minlength: 6,
            select: false,
        },
        role: {
            type: String,
            enum: ADMIN_ROLES,
            default: "ADMIN",
            index: true,
        },
        permissions: {
            type: [String],
            default: [],
        },
        useCustomPermissions: {
            type: Boolean,
            default: false,
        },
        status: {
            type: String,
            enum: ["ACTIVE", "INACTIVE"],
            default: "ACTIVE",
            index: true,
        },
        tokenVersion: {
            type: Number,
            default: 0,
        },
        requireOtp: {
            type: Boolean,
            default: true,
        },
        totpEnabled: {
            type: Boolean,
            default: false,
        },
        totpSecret: {
            type: String,
            default: null,
            select: false,
        },
        totpPendingSecret: {
            type: String,
            default: null,
            select: false,
        },
        totpPendingCreatedAt: {
            type: Date,
            default: null,
            select: false,
        },
        totpVerifiedAt: {
            type: Date,
            default: null,
        },
        totpLastUsedStep: {
            type: Number,
            default: null,
            select: false,
        },
        totpFailedAttempts: {
            type: Number,
            default: 0,
            select: false,
        },
        totpLockedUntil: {
            type: Date,
            default: null,
            select: false,
        },
        totpBackupCodes: {
            type: [
                {
                    codeHash: { type: String, required: true },
                    usedAt: { type: Date, default: null },
                },
            ],
            default: [],
            select: false,
        },
        lastLoginAt: {
            type: Date,
            default: null,
        },
    },
    { timestamps: true }
);

adminSchema.pre("validate", function () {
    if (!this.email || String(this.email).trim() === "") {
        this.email = undefined;
    }
    if (!this.phone && this.mobile) {
        this.phone = this.mobile;
    }
    if (!this.mobile && this.phone) {
        this.mobile = this.phone;
    }
    if (!this.useCustomPermissions && (!this.permissions || this.permissions.length === 0)) {
        this.permissions = ROLE_DEFAULT_PERMISSIONS[this.role] || [];
    }
});

adminSchema.methods.matchPassword = async function (enteredPassword) {
    return await bcrypt.compare(enteredPassword, this.password);
};

export default mongoose.model("Admin", adminSchema);
