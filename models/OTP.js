import mongoose from "mongoose";

const otpSchema = new mongoose.Schema(
    {
        mobile: {
            type: String,
            required: true,
            index: true,
        },
        otpHash: {
            type: String,
            required: true,
        },
        purpose: {
            type: String,
            enum: [
                "REGISTRATION",
                "LOGIN",
                "CHANGE_MOBILE",
                "PASSWORD_RESET",
                "ADMIN_LOGIN",
                "ADMIN_PASSWORD_RESET",
            ],
            required: true,
        },
        attempts: {
            type: Number,
            default: 0,
        },
        expiresAt: {
            type: Date,
            required: true,
        },
        verified: {
            type: Boolean,
            default: false,
        },
    },
    { timestamps: true }
);

otpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model("OTP", otpSchema);
