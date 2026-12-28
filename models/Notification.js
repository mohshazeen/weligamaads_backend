import mongoose from "mongoose";

const notificationSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        ad: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Ad",
            default: null,
        },
        type: {
            type: String,
            enum: [
                "AD_SUBMITTED",
                "AD_APPROVED",
                "AD_PUBLISHED",
                "AD_REJECTED",
                "AD_CORRECTION_REQUESTED",
                "AD_SUSPENDED",
                "AD_REACTIVATED",
                "SYSTEM",
            ],
            default: "SYSTEM",
        },
        title: {
            type: String,
            required: true,
            trim: true,
        },
        message: {
            type: String,
            required: true,
            trim: true,
        },
        read: {
            type: Boolean,
            default: false,
            index: true,
        },
        metadata: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
    },
    { timestamps: true }
);

notificationSchema.index({ user: 1, read: 1, createdAt: -1 });

export default mongoose.model("Notification", notificationSchema);
