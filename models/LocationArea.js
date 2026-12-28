import mongoose from "mongoose";

const locationAreaSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            unique: true,
            trim: true,
        },
        slug: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
            index: true,
        },
        district: {
            type: String,
            trim: true,
            default: "Matara",
        },
        lat: {
            type: Number,
            required: true,
        },
        lng: {
            type: Number,
            required: true,
        },
        description: {
            type: String,
            trim: true,
            default: "",
        },
        isDefault: {
            type: Boolean,
            default: false,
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

locationAreaSchema.index({ status: 1, sortOrder: 1, name: 1 });

export default mongoose.model("LocationArea", locationAreaSchema);
