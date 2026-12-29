import User from "../models/User.js";
import Ad from "../models/Ad.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import Report from "../models/Report.js";
import ActivityLog from "../models/ActivityLog.js";
import { findAreaCoordinate, normalizeAreaKey } from "../config/weligamaAreas.js";
import { buildCategoryFilterClause, escapeRegex } from "../utils/categoryHelper.js";

export const getOverview = async (req, res) => {
    try {
        const [
            totalUsers,
            activeUsers,
            suspendedUsers,
            totalAds,
            pendingAds,
            approvedScheduledAds,
            publishedAds,
            rejectedAds,
            suspendedAds,
            correctionRequestedAds,
            draftAds,
            totalCategories,
            openReports,
            viewsAgg,
            popularCategories,
            allCategories,
            popularAreas,
            recentAds,
            recentUsers,
            recentActivities,
        ] = await Promise.all([
            User.countDocuments(),
            User.countDocuments({ status: "ACTIVE" }),
            User.countDocuments({ status: "SUSPENDED" }),
            Ad.countDocuments(),
            Ad.countDocuments({ status: { $in: ["pending", "pending_review", "edit_pending"] } }),
            Ad.countDocuments({ status: "approved" }),
            Ad.countDocuments({ status: { $in: ["approved", "published"] } }),
            Ad.countDocuments({ status: "rejected" }),
            Ad.countDocuments({ status: "suspended" }),
            Ad.countDocuments({ status: "correction_requested" }),
            Ad.countDocuments({ status: "draft" }),
            Category.countDocuments({ status: "ACTIVE" }),
            Report.countDocuments({ status: { $in: ["OPEN", "UNDER_REVIEW"] } }),
            Ad.aggregate([{ $group: { _id: null, totalViews: { $sum: { $ifNull: ["$views", 0] } } } }]),
            Ad.aggregate([
                { $group: { _id: { $toLower: { $ifNull: ["$category", "other"] } }, count: { $sum: 1 }, views: { $sum: { $ifNull: ["$views", 0] } } } },
                { $sort: { count: -1 } },
                { $limit: 20 },
            ]),
            Category.find().sort({ sortOrder: 1, name: 1 }).lean(),
            Ad.aggregate([
                { $match: { location: { $exists: true, $ne: "" } } },
                { $group: { _id: "$location", count: { $sum: 1 } } },
                { $sort: { count: -1 } },
                { $limit: 10 },
            ]),
            Ad.find()
                .populate("user", "firstName lastName phone")
                .sort({ createdAt: -1 })
                .limit(6)
                .lean(),
            User.find().select("-password").sort({ createdAt: -1 }).limit(6).lean(),
            ActivityLog.find()
                .populate("admin", "name email role")
                .populate("user", "firstName lastName phone")
                .populate("ad", "title")
                .sort({ createdAt: -1 })
                .limit(12)
                .lean(),
        ]);

        const totalViews = viewsAgg[0]?.totalViews || 0;
        const catNameByKey = new Map();
        allCategories.forEach((cat) => {
            if (cat.slug) catNameByKey.set(String(cat.slug).toLowerCase(), cat.name);
            if (cat.name) catNameByKey.set(String(cat.name).trim().toLowerCase(), cat.name);
        });

        res.json({
            success: true,
            overview: {
                users: { total: totalUsers, active: activeUsers, suspended: suspendedUsers },
                ads: {
                    total: totalAds,
                    pending: pendingAds,
                    approved: approvedScheduledAds + publishedAds,
                    published: publishedAds,
                    rejected: rejectedAds,
                    suspended: suspendedAds,
                    correctionRequested: correctionRequestedAds,
                    draft: draftAds,
                    totalViews,
                },
                categories: { total: totalCategories },
                reports: { open: openReports },
            },
            popularCategories: popularCategories.map((c) => {
                const key = c._id || "other";
                return {
                    category: key,
                    categoryName: catNameByKey.get(key) || key,
                    count: c.count,
                    views: c.views,
                };
            }),
            popularAreas: popularAreas.map((a) => ({ area: a._id, count: a.count })),
            recentAds,
            recentUsers: recentUsers.map((u) => ({
                ...u,
                name: [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.phone,
            })),
            recentActivities,
        });
    } catch (error) {
        console.error("Analytics overview error:", error);
        res.status(500).json({ success: false, message: "Failed to load dashboard overview" });
    }
};

export const getUserAnalytics = async (req, res) => {
    try {
        const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - days);

        const [daily, total, active, suspended] = await Promise.all([
            User.aggregate([
                { $match: { createdAt: { $gte: startDate } } },
                { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
                { $sort: { _id: 1 } },
            ]),
            User.countDocuments(),
            User.countDocuments({ status: "ACTIVE" }),
            User.countDocuments({ status: "SUSPENDED" }),
        ]);

        res.json({
            success: true,
            summary: { total, active, suspended },
            daily: daily.map((d) => ({ date: d._id, count: d.count })),
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load user analytics" });
    }
};

export const getAdAnalytics = async (req, res) => {
    try {
        const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
        const startDate = new Date();
        startDate.setDate(startDate.getDate() - days);

        const [daily, statusStats, topViewedAds] = await Promise.all([
            Ad.aggregate([
                { $match: { createdAt: { $gte: startDate } } },
                { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } },
                { $sort: { _id: 1 } },
            ]),
            Ad.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
            Ad.find().select("title category location price salary views status createdAt").sort({ views: -1 }).limit(10).lean(),
        ]);

        res.json({
            success: true,
            daily: daily.map((d) => ({ date: d._id, count: d.count })),
            statusStats,
            topViewedAds,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load advertisement analytics" });
    }
};

export const getCategoryAnalytics = async (req, res) => {
    try {
        const [allCategories, stats] = await Promise.all([
            Category.find().sort({ sortOrder: 1, name: 1 }).lean(),
            Ad.aggregate([
                {
                    $group: {
                        _id: {
                            cat: { $toLower: { $ifNull: ["$category", "other"] } },
                            categoryId: "$categoryId",
                        },
                        total: { $sum: 1 },
                        live: { $sum: { $cond: [{ $in: ["$status", ["approved", "published"]] }, 1, 0] } },
                        pending: { $sum: { $cond: [{ $in: ["$status", ["pending", "pending_review", "edit_pending"]] }, 1, 0] } },
                        rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
                        views: { $sum: { $ifNull: ["$views", 0] } },
                    },
                },
            ]),
        ]);

        const mergedById = new Map();
        const keyToCatId = new Map();

        allCategories.forEach((cat) => {
            const idStr = String(cat._id);
            mergedById.set(idStr, {
                _id: cat._id,
                category: cat.slug,
                categoryName: cat.name,
                status: cat.status,
                sortOrder: cat.sortOrder || 0,
                subCategoryCount: (cat.subCategories || []).length,
                total: 0,
                live: 0,
                pending: 0,
                rejected: 0,
                views: 0,
            });
            if (cat.slug) keyToCatId.set(String(cat.slug).toLowerCase(), idStr);
            if (cat.name) keyToCatId.set(String(cat.name).trim().toLowerCase(), idStr);
        });

        const orphanEntries = new Map();
        stats.forEach((s) => {
            const catIdRaw = s._id?.categoryId ? String(s._id.categoryId) : "";
            const catKey = String(s._id?.cat || "other").trim().toLowerCase();
            const targetId =
                (catIdRaw && mergedById.has(catIdRaw) ? catIdRaw : null) ||
                keyToCatId.get(catKey) ||
                null;

            if (targetId) {
                const entry = mergedById.get(targetId);
                entry.total += s.total;
                entry.live += s.live;
                entry.pending += s.pending;
                entry.rejected += s.rejected;
                entry.views += s.views;
            } else {
                const existing = orphanEntries.get(catKey) || {
                    category: catKey,
                    categoryName: catKey,
                    status: "ACTIVE",
                    sortOrder: 999,
                    subCategoryCount: 0,
                    total: 0,
                    live: 0,
                    pending: 0,
                    rejected: 0,
                    views: 0,
                };
                existing.total += s.total;
                existing.live += s.live;
                existing.pending += s.pending;
                existing.rejected += s.rejected;
                existing.views += s.views;
                orphanEntries.set(catKey, existing);
            }
        });

        const combined = [...mergedById.values(), ...orphanEntries.values()].sort(
            (a, b) => b.total - a.total || (a.sortOrder || 0) - (b.sortOrder || 0)
        );

        res.json({
            success: true,
            categories: combined,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load category analytics" });
    }
};

/**
 * Provides full Sri Lanka + Weligama area-based advertisement coordinates & clustering data.
 * Uses verified ad coordinates if present, otherwise falls back to the configured area centroid
 * and explicitly tags coordinatePrecision ("verified" vs "approximate_area").
 */
export const getMapAds = async (req, res) => {
    try {
        const { category, status, area, search } = req.query;
        const filter = {};

        if (category) {
            const { clause } = await buildCategoryFilterClause(category);
            if (clause) {
                filter.$and = filter.$and || [];
                filter.$and.push(clause);
            }
        }
        if (status) {
            if (status === "pending_all") {
                filter.status = { $in: ["pending", "pending_review", "edit_pending"] };
            } else if (status === "live_all") {
                filter.status = { $in: ["approved", "published"] };
            } else {
                filter.status = status;
            }
        }
        if (area) {
            filter.location = { $regex: `^${escapeRegex(String(area).trim())}$`, $options: "i" };
        }
        if (search) {
            const regex = new RegExp(search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
            filter.$or = [
                { title: regex },
                { description: regex },
                { location: regex },
                { category: regex },
                { companyName: regex },
            ];
        }

        const [configuredAreas, ads] = await Promise.all([
            LocationArea.find({ status: "ACTIVE" }).sort({ sortOrder: 1, name: 1 }).lean(),
            Ad.find(filter)
                .populate("user", "firstName lastName phone")
                .sort({ createdAt: -1 })
                .limit(1000)
                .lean(),
        ]);

        const areaSummaryMap = new Map();
        configuredAreas.forEach((loc) => {
            areaSummaryMap.set(normalizeAreaKey(loc.name), {
                name: loc.name,
                slug: loc.slug,
                district: loc.district || "Matara",
                lat: loc.lat,
                lng: loc.lng,
                totalAds: 0,
                verifiedCoordsCount: 0,
                approximateCoordsCount: 0,
                categoryBreakdown: {},
                statusBreakdown: {},
            });
        });

        const mappedAds = [];
        const unmappedAds = [];

        for (const ad of ads) {
            const hasVerified =
                ad.coordinates &&
                Number.isFinite(ad.coordinates.lat) &&
                Number.isFinite(ad.coordinates.lng);

            const areaCoord = findAreaCoordinate(ad.location, configuredAreas);
            const areaKey = normalizeAreaKey(areaCoord?.name || ad.location);

            if (areaKey && !areaSummaryMap.has(areaKey) && areaCoord) {
                areaSummaryMap.set(areaKey, {
                    name: areaCoord.name,
                    slug: areaKey.replace(/\s+/g, "-"),
                    district: areaCoord.district || "Matara",
                    lat: areaCoord.lat,
                    lng: areaCoord.lng,
                    totalAds: 0,
                    verifiedCoordsCount: 0,
                    approximateCoordsCount: 0,
                    categoryBreakdown: {},
                    statusBreakdown: {},
                });
            }

            if (areaKey && areaSummaryMap.has(areaKey)) {
                const entry = areaSummaryMap.get(areaKey);
                entry.totalAds += 1;
                if (hasVerified) entry.verifiedCoordsCount += 1;
                else entry.approximateCoordsCount += 1;

                const catKey = (ad.category || "other").toLowerCase();
                entry.categoryBreakdown[catKey] = (entry.categoryBreakdown[catKey] || 0) + 1;

                const stKey = ad.status || "pending_review";
                entry.statusBreakdown[stKey] = (entry.statusBreakdown[stKey] || 0) + 1;
            }

            if (hasVerified || areaCoord) {
                mappedAds.push({
                    _id: ad._id,
                    title: ad.propertyType ? `${ad.propertyType} in ${ad.location}` : ad.title || "Untitled Ad",
                    category: ad.category || "other",
                    price: ad.price,
                    salary: ad.salary,
                    location: ad.location || areaCoord?.name || "",
                    status: ad.status,
                    views: ad.views || 0,
                    image: ad.images?.[0] || ad.image || null,
                    createdAt: ad.createdAt,
                    user: ad.user,
                    lat: hasVerified ? ad.coordinates.lat : areaCoord.lat,
                    lng: hasVerified ? ad.coordinates.lng : areaCoord.lng,
                    coordinatePrecision: hasVerified ? "verified" : "approximate_area",
                    areaName: areaCoord?.name || ad.location || "",
                    district: areaCoord?.district || "Matara",
                });
            } else {
                unmappedAds.push({
                    _id: ad._id,
                    title: ad.title,
                    location: ad.location || "",
                    category: ad.category,
                    status: ad.status,
                });
            }
        }

        res.json({
            success: true,
            areas: Array.from(areaSummaryMap.values()),
            ads: mappedAds,
            unmappedCount: unmappedAds.length,
            totalFiltered: ads.length,
        });
    } catch (error) {
        console.error("Map analytics error:", error);
        res.status(500).json({ success: false, message: "Failed to load map visualization data" });
    }
};

export const getActivityLogs = async (req, res) => {
    try {
        const { action, actorType, limit = 100, page = 1 } = req.query;
        const filter = {};
        if (action) filter.action = action;
        if (actorType) filter.actorType = actorType;

        const pageNum = Math.max(Number(page) || 1, 1);
        const limitNum = Math.min(Math.max(Number(limit) || 50, 1), 200);
        const skip = (pageNum - 1) * limitNum;

        const [activities, total] = await Promise.all([
            ActivityLog.find(filter)
                .populate("admin", "name email role")
                .populate("user", "firstName lastName phone")
                .populate("ad", "title status")
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limitNum)
                .lean(),
            ActivityLog.countDocuments(filter),
        ]);

        res.json({
            success: true,
            activities,
            total,
            page: pageNum,
            pages: Math.ceil(total / limitNum),
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load activity logs" });
    }
};
