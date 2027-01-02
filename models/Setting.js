import mongoose from "mongoose";

const settingSchema = new mongoose.Schema(
    {
        key: {
            type: String,
            default: "platform_settings",
            unique: true,
        },
        siteName: {
            type: String,
            default: "WeligamaAds",
        },
        tagline: {
            type: String,
            default: "Find everything in Weligama.",
        },
        supportPhone: {
            type: String,
            default: "+94 77 123 4567",
        },
        supportEmail: {
            type: String,
            default: "info@weligamaads.lk",
        },
        whatsappSupport: {
            type: String,
            default: "94771234567",
        },
        smsAdminOnNewAd: {
            type: Boolean,
            default: true,
        },
        smsAdminOnNewUser: {
            type: Boolean,
            default: false,
        },
        smsUserOnModeration: {
            type: Boolean,
            default: true,
        },
        smsUserOnModerationInitialized: {
            type: Boolean,
            default: true,
        },
        requireApprovalForEdits: {
            type: Boolean,
            default: true,
        },
        requireApprovalForEditsInitialized: {
            type: Boolean,
            default: true,
        },
        autoPublishApprovedAds: {
            type: Boolean,
            default: true,
        },
        autoApproveLegacyPending: {
            type: Boolean,
            default: false,
        },
        mapDefaultLat: {
            type: Number,
            default: 5.975,
        },
        mapDefaultLng: {
            type: Number,
            default: 80.4297,
        },
        mapDefaultZoom: {
            type: Number,
            default: 13,
        },
    },
    { timestamps: true }
);

export default mongoose.model("Setting", settingSchema);
