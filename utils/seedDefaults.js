import bcrypt from "bcryptjs";
import Admin from "../models/Admin.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import Setting from "../models/Setting.js";
import { EXISTING_WELIGAMA_AREAS } from "../config/weligamaAreas.js";
import { ALL_PERMISSIONS } from "../config/permissions.js";

const DEFAULT_CATEGORIES = [
    {
        name: "Vehicles",
        slug: "vehicle",
        icon: "car",
        description: "Cars, bikes, three-wheelers, vans, surf boards and more in Weligama.",
        sortOrder: 1,
        subCategories: [
            { name: "Car", slug: "car", sortOrder: 1 },
            { name: "Bike", slug: "bike", sortOrder: 2 },
            { name: "Three Wheeler", slug: "three-wheeler", sortOrder: 3 },
            { name: "Van", slug: "van", sortOrder: 4 },
            { name: "Lorry", slug: "lorry", sortOrder: 5 },
            { name: "Bus", slug: "bus", sortOrder: 6 },
            { name: "Truck", slug: "truck", sortOrder: 7 },
            { name: "Tractor", slug: "tractor", sortOrder: 8 },
            { name: "Jet Ski", slug: "jet-ski", sortOrder: 9 },
            { name: "Surf Board", slug: "surf-board", sortOrder: 10 },
            { name: "Other", slug: "other", sortOrder: 11 },
        ],
    },
    {
        name: "Property",
        slug: "property",
        icon: "home",
        description: "Lands, houses, villas, and commercial shops for sale or rent.",
        sortOrder: 2,
        subCategories: [
            { name: "House", slug: "house", sortOrder: 1 },
            { name: "Land", slug: "land", sortOrder: 2 },
            { name: "Shop", slug: "shop", sortOrder: 3 },
        ],
    },
    {
        name: "Electronics",
        slug: "electronics",
        icon: "device",
        description: "Mobile phones, laptops, TVs, appliances and electronic devices.",
        sortOrder: 3,
        subCategories: [
            { name: "Mobile Phones", slug: "mobile-phones", sortOrder: 1 },
            { name: "Computers & Laptops", slug: "computers-laptops", sortOrder: 2 },
            { name: "TV & Audio", slug: "tv-audio", sortOrder: 3 },
            { name: "Home Appliances", slug: "home-appliances", sortOrder: 4 },
            { name: "Accessories", slug: "accessories", sortOrder: 5 },
        ],
    },
    {
        name: "Jobs",
        slug: "jobs",
        icon: "briefcase",
        description: "Local hospitality, tourism, office, retail, and skilled job opportunities.",
        sortOrder: 4,
        subCategories: [
            { name: "Full-time", slug: "full-time", sortOrder: 1 },
            { name: "Part-time", slug: "part-time", sortOrder: 2 },
            { name: "Contract", slug: "contract", sortOrder: 3 },
            { name: "Internship", slug: "internship", sortOrder: 4 },
        ],
    },
    {
        name: "Pets",
        slug: "pets",
        icon: "paw",
        description: "Dogs, cats, birds, ornamental fish and pet care.",
        sortOrder: 5,
        subCategories: [
            { name: "Dog", slug: "dog", sortOrder: 1 },
            { name: "Cat", slug: "cat", sortOrder: 2 },
            { name: "Bird", slug: "bird", sortOrder: 3 },
            { name: "Fish", slug: "fish", sortOrder: 4 },
            { name: "Other", slug: "other", sortOrder: 5 },
        ],
    },
    {
        name: "Clothes",
        slug: "clothes",
        icon: "shirt",
        description: "Fashion, surfwear, everyday clothing and accessories.",
        sortOrder: 6,
        subCategories: [
            { name: "Men", slug: "men", sortOrder: 1 },
            { name: "Women", slug: "women", sortOrder: 2 },
            { name: "Kids", slug: "kids", sortOrder: 3 },
            { name: "Accessories", slug: "accessories", sortOrder: 4 },
        ],
    },
    {
        name: "Other",
        slug: "other",
        icon: "box",
        description: "Furniture, local services, businesses and general items.",
        sortOrder: 7,
        subCategories: [
            { name: "General", slug: "general", sortOrder: 1 },
            { name: "Local Services", slug: "local-services", sortOrder: 2 },
            { name: "Business Directory", slug: "business-directory", sortOrder: 3 },
        ],
    },
];

export const ensureSeededData = async () => {
    try {
        // 1. Seed existing 7 categories if collection is empty
        const catCount = await Category.countDocuments();
        if (catCount === 0) {
            await Category.insertMany(DEFAULT_CATEGORIES);
            console.log("[SEED] Seeded default WeligamaAds categories");
        } else {
            // Upgrade any previously seeded raw emoji icons to clean icon keys
            for (const def of DEFAULT_CATEGORIES) {
                await Category.updateOne(
                    { slug: def.slug, icon: { $nin: ["car", "home", "device", "briefcase", "paw", "shirt", "box", "tag"] } },
                    { $set: { icon: def.icon } }
                ).catch(() => {});
            }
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
