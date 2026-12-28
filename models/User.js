import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
    {
        firstName: String,
        lastName: String,
        phone: {
            type: String,
            unique: true,
            required: true,
        },
        email: {
            type: String,
            trim: true,
            lowercase: true,
            sparse: true,
        },
        password: String,
        otp: String,
        otpExpires: Date,

        profileImage: {
            type: String,
            default: "",
        },
        area: {
            type: String,
            trim: true,
            default: "",
        },
        accountType: {
            type: String,
            enum: ["individual", "business"],
            default: "individual",
        },
        businessName: {
            type: String,
            trim: true,
            default: "",
        },
        businessDescription: {
            type: String,
            trim: true,
            default: "",
        },
        role: {
            type: String,
            enum: ["USER", "ADVERTISER", "MODERATOR", "AD_MANAGER", "ADMIN", "SUPER_ADMIN"],
            default: "USER",
        },
        status: {
            type: String,
            enum: ["ACTIVE", "SUSPENDED"],
            default: "ACTIVE",
            index: true,
        },
        suspendedReason: {
            type: String,
            default: "",
        },
        suspendedAt: {
            type: Date,
            default: null,
        },
        tokenVersion: {
            type: Number,
            default: 0,
        },
        lastLoginAt: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: true,
        toJSON: { virtuals: true },
        toObject: { virtuals: true },
    }
);

userSchema.virtual("name").get(function () {
    return [this.firstName, this.lastName].filter(Boolean).join(" ").trim();
});

export default mongoose.model("User", userSchema);
