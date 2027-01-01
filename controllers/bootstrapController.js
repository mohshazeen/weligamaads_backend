import Ad from "../models/Ad.js";
import Banner from "../models/Banner.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import { EXISTING_WELIGAMA_AREAS } from "../config/weligamaAreas.js";
import {
    aggregateCategoryCounts,
    sanitizeCategoryIcon,
    sortCategoriesWithOtherLast,
} from "../utils/categoryHelper.js";
import { getPublicCache, setPublicCache } from "../utils/publicCache.js";
import { PUBLIC_AD_STATUSES } from "./adController.js";

const formatBanner = (banner) => {
    const desktop = banner.desktopImage || banner.image || "";
    return {
        ...banner,
        desktopImage: desktop,
        image: desktop,
        mobileImage: banner.mobileImage || "",
    };
};

export async function fetchPublicBannersData() {
    const cached = getPublicCache("banners:public");
    if (cached) return cached;

    const now = new Date();
    const banners = await Banner.find({
        status: "ACTIVE",
        $and: [
            { $or: [{ startDate: null }, { startDate: { $lte: now } }] },
            { $or: [{ endDate: null }, { endDate: { $gte: now } }] },
        ],
    })
        .sort({ sortOrder: 1, createdAt: -1 })
        .lean();

    const formatted = banners.map(formatBanner);
    setPublicCache("banners:public", formatted, 120_000);
    return formatted;
}

export async function fetchPublicCategoriesData() {
    const cached = getPublicCache("categories:public");
    if (cached) return cached;

    const [categories, adCounts] = await Promise.all([
        Category.find({ status: "ACTIVE" })
            .sort({ sortOrder: 1, name: 1 })
            .lean(),
        Ad.aggregate([
            { $match: { status: { $in: PUBLIC_AD_STATUSES } } },
            {
                $group: {
                    _id: {
                        cat: { $toLower: { $ifNull: ["$category", ""] } },
                        categoryId: "$categoryId",
                    },
                    count: { $sum: 1 },
                },
            },
        ]),
    ]);

    const countById = aggregateCategoryCounts(adCounts, categories);

    const enriched = sortCategoriesWithOtherLast(
        categories.map((cat) => {
            const activeSubs = (cat.subCategories || [])
                .filter((s) => s.status !== "INACTIVE")
                .sort(
                    (a, b) =>
                        (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) ||
                        String(a.name).localeCompare(String(b.name))
                );

            return {
                ...cat,
                icon: sanitizeCategoryIcon(cat.icon, cat.slug, cat.name),
                subCategories: activeSubs,
                adCount: countById[String(cat._id)] || 0,
            };
        })
    );

    setPublicCache("categories:public", enriched, 120_000);
    return enriched;
}

export async function fetchPublicLocationsData() {
    const cached = getPublicCache("locations:public");
    if (cached) return cached;

    const areas = await LocationArea.find({ status: "ACTIVE" })
        .sort({ sortOrder: 1, name: 1 })
        .lean();

    const result = areas.length === 0 ? EXISTING_WELIGAMA_AREAS : areas;
    setPublicCache("locations:public", result, 300_000);
    return result;
}

export async function fetchPublicHomeAdsData(adsLimit = 60) {
    const limitNum = Math.min(Math.max(Number(adsLimit) || 60, 1), 100);
    const cacheKey = `ads:home:${limitNum}`;
    const cached = getPublicCache(cacheKey);
    if (cached) return cached;

    let query = Ad.find({ status: { $in: PUBLIC_AD_STATUSES } });
    if (query && typeof query.select === "function") {
        query = query.select("-moderationHistory -moderationNotes -businessInfo -customAttributes");
    }
    if (query && typeof query.populate === "function") {
        query = query.populate("user", "firstName lastName phone area accountType businessName");
    }
    if (query && typeof query.sort === "function") {
        query = query.sort({ publishedAt: -1, createdAt: -1 });
    }
    if (query && typeof query.limit === "function") {
        query = query.limit(limitNum);
    }
    if (query && typeof query.lean === "function") {
        query = query.lean();
    }

    const ads = await query;
    const list = Array.isArray(ads) ? ads : [];
    setPublicCache(cacheKey, list, 30_000);
    return list;
}

export const getBootstrapData = async (req, res) => {
    try {
        const adsLimit = Math.min(Math.max(Number(req.query.adsLimit) || 60, 1), 100);
        const cacheKey = `bootstrap:home:${adsLimit}`;
        const cached = getPublicCache(cacheKey);

        if (cached) {
            res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=300");
            return res.json(cached);
        }

        const [banners, categories, locations, ads] = await Promise.all([
            fetchPublicBannersData(),
            fetchPublicCategoriesData(),
            fetchPublicLocationsData(),
            fetchPublicHomeAdsData(adsLimit),
        ]);

        const payload = {
            success: true,
            banners,
            categories,
            locations,
            ads,
        };

        setPublicCache(cacheKey, payload, 30_000);
        res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=300");
        res.json(payload);
    } catch (error) {
        console.error("Bootstrap error:", error);
        res.status(500).json({ success: false, message: "Failed to load marketplace data" });
    }
};
