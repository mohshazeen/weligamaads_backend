import mongoose from "mongoose";

const contactMessageSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        email: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
        },
        subject: {
            type: String,
            trim: true,
            default: "General Inquiry",
        },
        message: {
            type: String,
            required: true,
            trim: true,
        },
        status: {
            type: String,
            enum: ["NEW", "READ", "REPLIED"],
            default: "NEW",
        },
    },
    { timestamps: true }
);

export default mongoose.model("ContactMessage", contactMessageSchema);
