import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
    {
        firstName: String,
        lastName: String,
        phone: {
            type: String,
            unique: true,
            required: true,
        },
        password: String,
        otp: String,
        otpExpires: Date,
    },
    { timestamps: true }
);

export default mongoose.model("User", userSchema);