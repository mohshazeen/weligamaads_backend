import mongoose from "mongoose";

const subCategorySchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        slug: {
            type: String,
            trim: true,
            lowercase: true,
            default: "",
        },
        status: {
            type: String,
            enum: ["ACTIVE", "INACTIVE"],
            default: "ACTIVE",
        },
        sortOrder: {
            type: Number,
            default: 0,
        },
    },
    { _id: true }
);

const categorySchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            maxlength: 100,
        },
        slug: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
            index: true,
        },
        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: "",
        },
        icon: {
            type: String,
            trim: true,
            default: "box",
        },
        image: {
            type: String,
            default: "",
        },
        subCategories: {
            type: [subCategorySchema],
            default: [],
        },
        status: {
            type: String,
            enum: ["ACTIVE", "INACTIVE"],
            default: "ACTIVE",
            index: true,
        },
        sortOrder: {
            type: Number,
            default: 0,
        },
    },
    { timestamps: true }
);

categorySchema.index({ status: 1, sortOrder: 1 });
categorySchema.index({ "subCategories.slug": 1 });

export default mongoose.model("Category", categorySchema);
