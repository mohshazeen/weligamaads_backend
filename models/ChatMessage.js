import mongoose from "mongoose";

const chatMessageSchema = new mongoose.Schema(
    {
        sender: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        recipient: {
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
        text: {
            type: String,
            required: true,
            trim: true,
            maxlength: 1000,
        },
        read: {
            type: Boolean,
            default: false,
        },
    },
    { timestamps: true }
);

chatMessageSchema.index({ sender: 1, recipient: 1, createdAt: 1 });

export default mongoose.model("ChatMessage", chatMessageSchema);
