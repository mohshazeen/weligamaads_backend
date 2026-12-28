import mongoose from "mongoose";

const activityLogSchema = new mongoose.Schema(
    {
        action: {
            type: String,
            required: true,
            index: true,
        },
        actorType: {
            type: String,
            enum: ["ADMIN", "USER", "SYSTEM"],
            default: "SYSTEM",
        },
        admin: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
            index: true,
        },
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
            index: true,
        },
        ad: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Ad",
            default: null,
            index: true,
        },
        targetId: {
            type: String,
            default: "",
        },
        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: "",
        },
        metadata: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
    },
    { timestamps: true }
);

activityLogSchema.index({ createdAt: -1 });

export default mongoose.model("ActivityLog", activityLogSchema);
