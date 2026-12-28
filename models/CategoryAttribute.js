import mongoose from "mongoose";

const categoryAttributeSchema = new mongoose.Schema(
    {
        categorySlug: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            index: true,
        },
        subCategory: {
            type: String,
            trim: true,
            default: "",
        },
        key: {
            type: String,
            required: true,
            trim: true,
        },
        label: {
            type: String,
            required: true,
            trim: true,
        },
        fieldType: {
            type: String,
            enum: ["text", "number", "dropdown", "multi_select", "boolean", "date"],
            default: "text",
        },
        options: {
            type: [String],
            default: [],
        },
        placeholder: {
            type: String,
            trim: true,
            default: "",
        },
        required: {
            type: Boolean,
            default: false,
        },
        sortOrder: {
            type: Number,
            default: 0,
        },
        status: {
            type: String,
            enum: ["ACTIVE", "INACTIVE"],
            default: "ACTIVE",
            index: true,
        },
    },
    { timestamps: true }
);

categoryAttributeSchema.index({ categorySlug: 1, key: 1 }, { unique: true });

export default mongoose.model("CategoryAttribute", categoryAttributeSchema);
