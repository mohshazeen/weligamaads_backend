import mongoose from "mongoose";

const adSchema = new mongoose.Schema(
    {
        title: String,
        price: Number,
        category: String,

        description: String,
            images: [String], // 🔥 multiple images


        // 🔥 ADD THESE FIELDS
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
        // 🔥 PETS
        petType: String,
        gender: String,
        breed: String,
        age: String,
        healthCondition: String,
        vaccinated: String,
        trained: String,

        // 🔥 JOBS
        companyName: String,
        jobType: String,
        salary: String,
        whatsappNumber: String,


        // 🔥 PROPERTY
        propertyType: String,
        landSize: String,
        houseSize: String,
        bedrooms: String,
        bathrooms: String,
        shopSize: String,
        parking: String,
            purpose: String, // 🔥 ADD THIS

        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
        },
            negotiable: {
                    type: Boolean,
                    default: false,
            },

        status: {
            type: String,
            enum: ['pending', 'approved'],
            default: 'pending'
        },
        publishAt: {
            type: Date
        }
    },
    { timestamps: true }
);

export default mongoose.model("Ad", adSchema);