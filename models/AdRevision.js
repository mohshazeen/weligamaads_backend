import mongoose from "mongoose";

const adRevisionSchema = new mongoose.Schema(
    {
        ad: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Ad",
            required: true,
            index: true,
        },
        submittedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        previousData: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        proposedData: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        status: {
            type: String,
            enum: ["PENDING", "APPROVED", "REJECTED"],
            default: "PENDING",
            index: true,
        },
        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        reviewedAt: {
            type: Date,
            default: null,
        },
        rejectionReason: {
            type: String,
            trim: true,
            default: "",
        },
    },
    { timestamps: true }
);

adRevisionSchema.index({ ad: 1, status: 1 });

export default mongoose.model("AdRevision", adRevisionSchema);
