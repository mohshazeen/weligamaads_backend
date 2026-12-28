import mongoose from "mongoose";

const reportSchema = new mongoose.Schema(
    {
        ad: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Ad",
            required: true,
            index: true,
        },
        reporterUser: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
        },
        reporterName: {
            type: String,
            trim: true,
            default: "Anonymous",
        },
        reporterPhone: {
            type: String,
            trim: true,
            default: "",
        },
        reason: {
            type: String,
            required: true,
            trim: true,
        },
        details: {
            type: String,
            trim: true,
            maxlength: 2000,
            default: "",
        },
        status: {
            type: String,
            enum: ["OPEN", "UNDER_REVIEW", "RESOLVED", "DISMISSED"],
            default: "OPEN",
            index: true,
        },
        resolutionNote: {
            type: String,
            trim: true,
            default: "",
        },
        resolvedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        resolvedAt: {
            type: Date,
            default: null,
        },
    },
    { timestamps: true }
);

reportSchema.index({ status: 1, createdAt: -1 });

export default mongoose.model("Report", reportSchema);
