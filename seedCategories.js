import "./config/env.js";
import mongoose from "mongoose";
import connectDB from "./config/db.js";
import Category from "./models/Category.js";
import { ensureSeededCategories } from "./utils/seedDefaults.js";

const run = async () => {
    try {
        const connected = await connectDB();
        if (!connected) {
            console.error("[MIGRATE] Unable to connect to MongoDB. Check MONGO_URI in backend/.env.");
            process.exit(1);
        }

        const report = await ensureSeededCategories({ syncExpandedSubCategories: true });
        const allCategories = await Category.find().sort({ sortOrder: 1, name: 1 }).lean();

        console.log("[MIGRATE] Category migration completed idempotently.");
        console.log("[MIGRATE] Created:", report.created.length, report.created);
        console.log("[MIGRATE] Preserved existing:", report.preserved.length, report.preserved);
        console.log("[MIGRATE] Added missing subcategories:", report.updatedSubCategories);
        console.log(
            "[MIGRATE] Total categories in MongoDB:",
            allCategories.length,
            allCategories.map((c) => `${c.name} (${c.slug}, ${(c.subCategories || []).length} subcats)`)
        );

        await mongoose.disconnect();
        process.exit(0);
    } catch (err) {
        console.error("[MIGRATE] Error:", err.message);
        await mongoose.disconnect().catch(() => {});
        process.exit(1);
    }
};

run();
