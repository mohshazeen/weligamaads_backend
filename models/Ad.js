import mongoose from "mongoose";

const moderationHistorySchema = new mongoose.Schema(
    {
        action: {
            type: String,
            required: true,
        },
        fromStatus: {
            type: String,
            default: "",
        },
        toStatus: {
            type: String,
            default: "",
        },
        reason: {
            type: String,
            default: "",
        },
        note: {
            type: String,
            default: "",
        },
        actorType: {
            type: String,
            enum: ["USER", "ADMIN", "SYSTEM"],
            default: "SYSTEM",
        },
        actorId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null,
        },
        actorName: {
            type: String,
            default: "",
        },
        createdAt: {
            type: Date,
            default: Date.now,
        },
    },
    { _id: true }
);

const moderationNoteSchema = new mongoose.Schema(
    {
        note: {
            type: String,
            required: true,
            trim: true,
        },
        admin: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        adminName: {
            type: String,
            default: "Admin",
        },
        createdAt: {
            type: Date,
            default: Date.now,
        },
    },
    { _id: true }
);

const adSchema = new mongoose.Schema(
    {
        title: String,
        price: Number,
        category: String,
        categoryId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Category",
            default: null,
            index: true,
        },
        subCategory: {
            type: String,
            trim: true,
            default: "",
        },
        subCategoryId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null,
        },

        description: String,
        images: [String], // multiple images
        image: String, // primary image convenience field

        // VEHICLES / ELECTRONICS / GENERAL
        brand: String,
        model: String,
        year: String,
        mileage: String,
        engine: String,
        condition: String,
        type: String,
        warranty: String,
        location: String,
        contactNumber: String,

        // PETS
        petType: String,
        gender: String,
        breed: String,
        age: String,
        healthCondition: String,
        vaccinated: String,
        trained: String,

        // JOBS
        companyName: String,
        jobType: String,
        salary: String,
        whatsappNumber: String,

        // PROPERTY
        propertyType: String,
        landSize: String,
        houseSize: String,
        bedrooms: String,
        bathrooms: String,
        shopSize: String,
        parking: String,
        purpose: String,

        // BUSINESS & DYNAMIC ATTRIBUTES
        businessName: {
            type: String,
            trim: true,
            default: "",
        },
        businessInfo: {
            name: { type: String, default: "" },
            phone: { type: String, default: "" },
            whatsapp: { type: String, default: "" },
            operatingHours: { type: String, default: "" },
            address: { type: String, default: "" },
        },
        customAttributes: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },

        // GEOLOCATION
        coordinates: {
            lat: { type: Number, default: null },
            lng: { type: Number, default: null },
        },
        coordinateSource: {
            type: String,
            enum: ["verified", "area_centroid", "none"],
            default: "none",
        },

        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
        negotiable: {
            type: Boolean,
            default: false,
        },
        instantDelivery: {
            type: Boolean,
            default: false,
        },

        // METRICS
        views: {
            type: Number,
            default: 0,
        },

        // WORKFLOW STATUSES (backward-compatible with existing 'pending' and 'approved')
        status: {
            type: String,
            enum: [
                "draft",
                "pending",
                "pending_review",
                "approved",
                "published",
                "rejected",
                "correction_requested",
                "suspended",
                "edit_pending",
            ],
            default: "pending_review",
            index: true,
        },
        publishAt: {
            type: Date,
        },
        publishedAt: {
            type: Date,
            default: null,
        },
        approvedAt: {
            type: Date,
            default: null,
        },
        approvedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        rejectedAt: {
            type: Date,
            default: null,
        },
        rejectedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        rejectionReason: {
            type: String,
            default: "",
        },
        correctionRequestedAt: {
            type: Date,
            default: null,
        },
        correctionNote: {
            type: String,
            default: "",
        },
        suspendedAt: {
            type: Date,
            default: null,
        },
        suspendedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Admin",
            default: null,
        },
        suspensionReason: {
            type: String,
            default: "",
        },

        moderationNotes: {
            type: [moderationNoteSchema],
            default: [],
        },
        moderationHistory: {
            type: [moderationHistorySchema],
            default: [],
        },
    },
    { timestamps: true }
);

adSchema.index({ status: 1, publishedAt: -1, createdAt: -1 });
adSchema.index({ status: 1, createdAt: -1 });
adSchema.index({ category: 1, status: 1, createdAt: -1 });
adSchema.index({ category: 1, subCategory: 1, status: 1, createdAt: -1 });
adSchema.index({ categoryId: 1, status: 1, createdAt: -1 });
adSchema.index({ subCategory: 1, status: 1 });
adSchema.index({ location: 1, status: 1 });
adSchema.index({ user: 1, status: 1, createdAt: -1 });
adSchema.index({ views: -1 });

export default mongoose.model("Ad", adSchema);
