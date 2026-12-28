import mongoose from "mongoose";

const bannerSchema = new mongoose.Schema(
    {
        label: {
            type: String,
            trim: true,
            maxlength: 100,
            default: "",
        },
        title: {
            type: String,
            trim: true,
            default: "",
        },
        subtitle: {
            type: String,
            trim: true,
            maxlength: 300,
            default: "",
        },
        description: {
            type: String,
            trim: true,
            maxlength: 500,
            default: "",
        },
        image: {
            type: String,
            default: "",
            trim: true,
        },
        desktopImage: {
            type: String,
            default: "",
            trim: true,
        },
        mobileImage: {
            type: String,
            default: "",
            trim: true,
        },
        buttonText: {
            type: String,
            trim: true,
            maxlength: 80,
            default: "",
        },
        buttonLink: {
            type: String,
            trim: true,
            default: "",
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
            index: true,
        },
        startDate: {
            type: Date,
            default: null,
        },
        endDate: {
            type: Date,
            default: null,
        },
        createdBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        updatedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
    },
    { timestamps: true }
);

bannerSchema.pre("validate", function () {
    if (!this.desktopImage && this.image) {
        this.desktopImage = this.image;
    }
    if (!this.image && this.desktopImage) {
        this.image = this.desktopImage;
    }
});

bannerSchema.index({ status: 1, sortOrder: 1 });

export default mongoose.model("Banner", bannerSchema);
