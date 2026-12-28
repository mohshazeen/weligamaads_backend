import "./config/env.js";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import connectDB from "./config/db.js";
import Admin from "./models/Admin.js";
import { ALL_PERMISSIONS } from "./config/permissions.js";

const seedAdmin = async () => {
    try {
        if (!process.env.MONGO_URI) {
            throw new Error("MONGO_URI is not set in backend/.env");
        }

        const phone = (process.env.SEED_ADMIN_PHONE || process.env.SEED_ADMIN_MOBILE || "").trim();
        const password = (process.env.SEED_ADMIN_PASSWORD || "").trim();
        const email = (process.env.SEED_ADMIN_EMAIL || "").trim().toLowerCase();
        const name = (process.env.SEED_ADMIN_NAME || "WeligamaAds Super Admin").trim();

        if (!phone || !password) {
            throw new Error(
                "SEED_ADMIN_MOBILE (or SEED_ADMIN_PHONE) and SEED_ADMIN_PASSWORD must be configured in backend/.env"
            );
        }

        await connectDB();

        const dupChecks = [{ phone }, { mobile: phone }];
        if (email) dupChecks.push({ email });

        const hashedPassword = await bcrypt.hash(password, 12);
        const existing = await Admin.findOne({ $or: dupChecks });

        if (existing) {
            existing.name = name;
            existing.phone = phone;
            existing.mobile = phone;
            existing.password = hashedPassword;
            existing.role = "SUPER_ADMIN";
            existing.permissions = [...ALL_PERMISSIONS];
            existing.status = "ACTIVE";
            existing.requireOtp = true;
            if (email) existing.email = email;
            await existing.save();

            console.log("Super Admin synced/updated successfully from backend/.env configuration.");
            await mongoose.connection.close();
            process.exit(0);
        }

        const payload = {
            name,
            phone,
            mobile: phone,
            password: hashedPassword,
            role: "SUPER_ADMIN",
            permissions: [...ALL_PERMISSIONS],
            status: "ACTIVE",
            requireOtp: true,
        };
        if (email) {
            payload.email = email;
        }

        await Admin.create(payload);

        console.log("Super Admin account created successfully from backend/.env configuration.");
        await mongoose.connection.close();
        process.exit(0);
    } catch (err) {
        console.error("Admin seed failed:", err.message);
        if (mongoose.connection.readyState !== 0) {
            await mongoose.connection.close();
        }
        process.exit(1);
    }
};

seedAdmin();
