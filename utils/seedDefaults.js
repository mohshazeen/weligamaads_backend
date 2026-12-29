import bcrypt from "bcryptjs";
import Admin from "../models/Admin.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import Setting from "../models/Setting.js";
import { EXISTING_WELIGAMA_AREAS } from "../config/weligamaAreas.js";
import { ALL_PERMISSIONS } from "../config/permissions.js";
import {
    DEFAULT_CATEGORIES,
    EXISTING_DEFAULT_CATEGORIES,
    EXPANDED_CATEGORIES,
} from "../config/defaultCategories.js";

const VALID_ICON_KEYS = [
    "car",
    "home",
    "device",
    "briefcase",
    "paw",
    "shirt",
    "box",
    "tag",
    "sofa",
    "sparkles",
    "wrench",
    "backpack",
    "globe",
    "shopping-basket",
];

const escapeRegex = (val) => String(val || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Idempotently ensures default and expanded WeligamaAds categories exist
 * without duplicating or overwriting existing categories or admin customizations.
 */
export const ensureSeededCategories = async ({ syncExpandedSubCategories = false } = {}) => {
    const existingSlugs = new Set(EXISTING_DEFAULT_CATEGORIES.map((c) => c.slug));
    const report = {
        created: [],
        preserved: [],
        updatedSubCategories: [],
    };

    for (const def of DEFAULT_CATEGORIES) {
        const existing = await Category.findOne({
            $or: [
                { slug: def.slug },
                { name: { $regex: `^${escapeRegex(def.name)}$`, $options: "i" } },
            ],
        });

        if (!existing) {
            await Category.create(def);
            report.created.push(def.name);
            continue;
        }

        report.preserved.push(existing.name);

        // Upgrade legacy emoji/invalid icons on existing default categories only
        if (existingSlugs.has(existing.slug) && !VALID_ICON_KEYS.includes(existing.icon)) {
            existing.icon = def.icon;
            await existing.save();
        }

        // For newly expanded categories, optionally ensure any missing default subcategories exist
        if (syncExpandedSubCategories && EXPANDED_CATEGORIES.some((e) => e.slug === def.slug)) {
            const existingSubSlugs = new Set(
                (existing.subCategories || []).map((s) => String(s.slug || "").toLowerCase())
            );
            const existingSubNames = new Set(
                (existing.subCategories || []).map((s) => String(s.name || "").trim().toLowerCase())
            );
            const missingSubs = (def.subCategories || []).filter(
                (sub) =>
                    !existingSubSlugs.has(sub.slug.toLowerCase()) &&
                    !existingSubNames.has(sub.name.toLowerCase())
            );

            if (missingSubs.length > 0) {
                existing.subCategories.push(...missingSubs);
                await existing.save();
                report.updatedSubCategories.push({
                    category: existing.name,
                    added: missingSubs.map((s) => s.name),
                });
            }
        }
    }

    return report;
};

export const ensureSeededData = async () => {
    try {
        // 1. Seed default & expanded categories idempotently without disturbing existing records
        const catReport = await ensureSeededCategories({ syncExpandedSubCategories: false });
        if (catReport.created.length > 0) {
            console.log(`[SEED] Added ${catReport.created.length} WeligamaAds categories:`, catReport.created.join(", "));
        }

        // 2. Seed existing 26 Weligama areas if LocationArea collection is empty
        const areaCount = await LocationArea.countDocuments();
        if (areaCount === 0) {
            const areaDocs = EXISTING_WELIGAMA_AREAS.map((area, idx) => ({
                name: area.name,
                slug: area.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
                district: area.district || "Matara",
                lat: area.lat,
                lng: area.lng,
                isDefault: true,
                status: "ACTIVE",
                sortOrder: idx + 1,
            }));
            await LocationArea.insertMany(areaDocs);
            console.log(`[SEED] Seeded ${areaDocs.length} Weligama area coordinates`);
        }

        // 3. Ensure singleton settings exist
        await Setting.findOneAndUpdate(
            { key: "platform_settings" },
            { $setOnInsert: { key: "platform_settings" } },
            { upsert: true, returnDocument: "after" }
        );

        // 4. Ensure at least one Super Admin exists if Admin collection is empty (read strictly from backend/.env)
        const adminCount = await Admin.countDocuments();
        if (adminCount === 0) {
            const email = (process.env.SEED_ADMIN_EMAIL || "").trim().toLowerCase();
            const phone = (process.env.SEED_ADMIN_PHONE || process.env.SEED_ADMIN_MOBILE || "").trim();
            const rawPassword = (process.env.SEED_ADMIN_PASSWORD || "").trim();
            const name = (process.env.SEED_ADMIN_NAME || "WeligamaAds Super Admin").trim();

            if (!phone || !rawPassword) {
                console.warn(
                    "[SEED] No Admin users exist and SEED_ADMIN_MOBILE/SEED_ADMIN_PASSWORD are not set in backend/.env."
                );
                return;
            }

            const hashedPassword = await bcrypt.hash(rawPassword, 12);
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
            console.log("[SEED] Seeded Super Admin from backend/.env configuration");
        }
    } catch (error) {
        console.error("[SEED] Seed defaults warning:", error.message);
    }
};
