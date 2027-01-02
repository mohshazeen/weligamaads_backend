import fs from "fs";
import mongoose from "mongoose";
import Ad from "../models/Ad.js";
import AdRevision from "../models/AdRevision.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import Report from "../models/Report.js";
import Notification from "../models/Notification.js";
import ActivityLog from "../models/ActivityLog.js";
import Setting from "../models/Setting.js";
import cloudinary from "../config/cloudinary.js";
import { notifyAllActiveAdminsAdForReview } from "../utils/smsService.js";
import { findAreaCoordinate } from "../config/weligamaAreas.js";
import { extractAdObjectId } from "../utils/seoSlug.js";
import {
    escapeRegex,
    resolveCategoryAndSubCategory,
    buildCategoryFilterClause,
    buildSubCategoryFilterClause,
    buildCategoryLookupQuery,
} from "../utils/categoryHelper.js";
import { getPublicCache, setPublicCache, invalidatePublicCache } from "../utils/publicCache.js";

export const PUBLIC_AD_STATUSES = ["approved", "published", "edit_pending"];

const applyPublicAdQueryOpts = (q, sortOption, { skip, limit } = {}) => {
    if (q && typeof q.select === "function") {
        q = q.select("-moderationHistory -moderationNotes");
    }
    if (q && typeof q.populate === "function") {
        q = q.populate("user", "firstName lastName phone area accountType businessName");
    }
    if (q && typeof q.sort === "function" && sortOption) {
        q = q.sort(sortOption);
    }
    if (typeof skip === "number" && q && typeof q.skip === "function") {
        q = q.skip(skip);
    }
    if (typeof limit === "number" && q && typeof q.limit === "function") {
        q = q.limit(limit);
    }
    if (q && typeof q.lean === "function") {
        q = q.lean();
    }
    return q;
};

const safeIncrementViews = async (adId) => {
    try {
        const updated = await Ad.findOneAndUpdate(
            { _id: adId, status: { $in: PUBLIC_AD_STATUSES } },
            [{ $set: { views: { $add: [{ $ifNull: ["$views", 0] }, 1] } } }],
            { returnDocument: "after", select: "views status" }
        ).lean();
        if (updated) {
            return Number(updated.views || 0);
        }
    } catch {
        const doc = await Ad.findById(adId).select("views status").catch(() => null);
        if (doc && PUBLIC_AD_STATUSES.includes(doc.status)) {
            const nextViews = Number(doc.views || 0) + 1;
            await Ad.updateOne({ _id: adId }, { $set: { views: nextViews } }).catch(() => {});
            return nextViews;
        }
    }
    return null;
};

const safeLower = (val) =>
    typeof val === "string" ? val.toLowerCase().trim() : undefined;

const safeQueryStr = (val) =>
    typeof val === "string" ? val.trim() : "";

const isDigitalCategorySlug = (cat) =>
    String(cat || "").trim().toLowerCase() === "digital-products-online-services";

const parseBooleanFlag = (val) => val === "true" || val === true;

const parseJsonMaybe = (val, fallback) => {
    if (val === undefined || val === null || val === "") return fallback;
    if (typeof val === "object") return val;
    try {
        return JSON.parse(val);
    } catch {
        return fallback;
    }
};

const extractUploadedImages = async (files = []) => {
    if (!files || files.length === 0) return [];

    const urls = await Promise.all(
        files.map(async (file) => {
            if (file.path && file.path.startsWith("http")) {
                return file.path;
            }
            const result = await cloudinary.uploader.upload(file.path, {
                folder: "weligama_ads",
            });
            try {
                if (fs.existsSync(file.path)) {
                    fs.unlinkSync(file.path);
                }
            } catch (err) {
                console.error("File delete error:", err);
            }
            return result.secure_url;
        })
    );

    return urls.filter(Boolean);
};

// CREATE AD
export const createAd = async (req, res) => {
    try {
        if (!req.user) {
            return res.status(401).json({
                message: "User not authenticated",
            });
        }

        if (req.user.status === "SUSPENDED") {
            return res.status(403).json({
                message: "Your account is suspended",
            });
        }

        const imagePaths = await extractUploadedImages(req.files);

        if (Array.isArray(req.body.category)) {
            req.body.category = req.body.category[req.body.category.length - 1];
        }
        if (Array.isArray(req.body.subCategory)) {
            req.body.subCategory = req.body.subCategory[req.body.subCategory.length - 1];
        }

        const categoryVal = String(req.body.category || "").trim();
        const categoryIdVal = String(req.body.categoryId || "").trim();
        const locationVal = String(req.body.location || "").trim();
        const titleOrTypeVal = String(req.body.title || req.body.propertyType || "").trim();

        if ((!categoryVal && !categoryIdVal) || !locationVal || !titleOrTypeVal) {
            return res.status(400).json({
                message: "Category, location, and listing title are required",
            });
        }

        let resolvedCategory = categoryVal;
        let resolvedCategoryId = null;
        let resolvedSubCategory = String(req.body.subCategory || "").trim();
        let resolvedSubCategoryId = null;

        if (mongoose.connection.readyState === 1) {
            const catResolution = await resolveCategoryAndSubCategory({
                category: categoryVal,
                categoryId: categoryIdVal,
                subCategory: resolvedSubCategory,
                subCategoryId: req.body.subCategoryId,
                isCustomSubCategory: parseBooleanFlag(req.body.isCustomSubCategory),
                requireActive: true,
            });
            if (catResolution.error) {
                return res.status(catResolution.statusCode || 400).json({ message: catResolution.error });
            }
            resolvedCategory = catResolution.categorySlug;
            resolvedCategoryId = catResolution.categoryDoc._id;
            resolvedSubCategory = catResolution.subCategoryName;
            resolvedSubCategoryId = catResolution.subCategoryDoc?._id || null;
        }

        if (req.body.price !== undefined && req.body.price !== "") {
            const parsedPrice = Number(req.body.price);
            if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
                return res.status(400).json({ message: "Price must be a valid non-negative number" });
            }
        }
        if (req.body.salary !== undefined && req.body.salary !== "") {
            const parsedSalary = Number(req.body.salary);
            if (!Number.isFinite(parsedSalary) || parsedSalary < 0) {
                return res.status(400).json({ message: "Salary must be a valid non-negative number" });
            }
        }

        const isDraft =
            req.body.isDraft === "true" ||
            req.body.isDraft === true ||
            req.body.status === "draft";

        const customAttributes = parseJsonMaybe(req.body.customAttributes, {});
        const businessInfo = parseJsonMaybe(req.body.businessInfo, {});
        const parsedCoords = parseJsonMaybe(req.body.coordinates, null);

        let coordinates = { lat: null, lng: null };
        let coordinateSource = "none";
        if (
            parsedCoords &&
            Number.isFinite(Number(parsedCoords.lat)) &&
            Number.isFinite(Number(parsedCoords.lng))
        ) {
            coordinates = {
                lat: Number(parsedCoords.lat),
                lng: Number(parsedCoords.lng),
            };
            coordinateSource = "verified";
        }

        const initialStatus = isDraft ? "draft" : "pending_review";
        const actorName =
            [req.user.firstName, req.user.lastName].filter(Boolean).join(" ").trim() ||
            req.user.phone;

        const ad = await Ad.create({
            title: req.body.title,
            price: req.body.price !== undefined && req.body.price !== "" ? Number(req.body.price) : undefined,
            description: req.body.description,
            location: req.body.location,

            category: resolvedCategory,
            categoryId: resolvedCategoryId,
            subCategory: resolvedSubCategory,
            subCategoryId: resolvedSubCategoryId,

            brand: req.body.brand,
            condition: req.body.condition,
            warranty: req.body.warranty,

            model: req.body.model,
            year: req.body.year,
            mileage: req.body.mileage,
            engine: req.body.engine,
            type: safeLower(req.body.type),

            petType: req.body.petType,
            gender: req.body.gender,
            breed: req.body.breed,
            age: req.body.age,
            healthCondition: req.body.healthCondition,
            vaccinated: req.body.vaccinated,
            trained: req.body.trained,

            companyName: req.body.companyName,
            jobType: req.body.jobType,
            salary:
                req.body.salary && req.body.salary !== ""
                    ? Number(req.body.salary)
                    : null,
            whatsappNumber: req.body.whatsappNumber,

            propertyType: safeLower(req.body.propertyType),
            purpose: req.body.purpose,
            landSize: req.body.landSize,
            houseSize: req.body.houseSize,
            bedrooms: req.body.bedrooms,
            bathrooms: req.body.bathrooms,
            shopSize: req.body.shopSize,
            parking: req.body.parking,

            businessName: req.body.businessName || req.body.companyName || "",
            businessInfo,
            customAttributes,
            coordinates,
            coordinateSource,

            user: req.user._id || req.user.id,
            contactNumber: req.body.contactNumber || req.user.phone,

            negotiable: parseBooleanFlag(req.body.negotiable),
            instantDelivery:
                isDigitalCategorySlug(resolvedCategory) &&
                parseBooleanFlag(req.body.instantDelivery),

            images: imagePaths,
            image: imagePaths[0] || null,

            status: initialStatus,
            moderationHistory: [
                {
                    action: isDraft ? "SAVED_DRAFT" : "SUBMITTED_FOR_REVIEW",
                    fromStatus: "",
                    toStatus: initialStatus,
                    note: isDraft ? "Saved as draft by advertiser" : "Submitted for admin review",
                    actorType: "USER",
                    actorId: req.user._id || req.user.id,
                    actorName,
                },
            ],
        });

        await ActivityLog.create({
            action: isDraft ? "AD_DRAFT_SAVED" : "AD_SUBMITTED",
            actorType: "USER",
            user: req.user._id || req.user.id,
            ad: ad._id,
            description: `${isDraft ? "Draft saved" : "New advertisement submitted for review"}: ${ad.title || ad.propertyType || ad._id}`,
        }).catch(() => {});

        if (!isDraft) {
            await Notification.create({
                user: req.user._id || req.user.id,
                ad: ad._id,
                type: "AD_SUBMITTED",
                title: "Advertisement Received for Review",
                message: `Your advertisement "${ad.title || ad.propertyType || "Listing"}" has been received and is pending review.`,
            }).catch(() => {});

            // Notify ALL active admins via SMS
            await notifyAllActiveAdminsAdForReview(ad, { isResubmission: false });
        }

        invalidatePublicCache(["ads"]);

        res.status(201).json({
            message: isDraft
                ? "Your advertisement has been saved as a draft."
                : "Your ad is under review. It will take 1–3 hours to approve.",
            ad,
        });
    } catch (error) {
        console.error("CREATE AD ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};

// GET ALL PUBLIC ADS (preserves plain-array response unless paginated=true)
export const getAds = async (req, res) => {
    try {
        const search = safeQueryStr(req.query.search);
        const searchText = search.toLowerCase();
        const category = safeQueryStr(req.query.category);
        const subCategory = safeQueryStr(req.query.subCategory);
        const location = safeQueryStr(req.query.location);
        const minPrice = safeQueryStr(req.query.minPrice);
        const maxPrice = safeQueryStr(req.query.maxPrice);
        const sort = safeQueryStr(req.query.sort) || "newest";
        const { page, limit, paginated } = req.query;

        const filter = { status: { $in: PUBLIC_AD_STATUSES } };

        if (searchText) {
            const expandedCore = searchText
                .replace(/\b(in weligama|in mirissa|in midigama|in ahangama|in matara|for sale|for rent)\b/gi, " ")
                .replace(/\s+/g, " ")
                .trim();

            const synonymTerms = [searchText];
            if (expandedCore && expandedCore !== searchText) {
                synonymTerms.push(expandedCore);
            }
            if (/\belectricals?\b/i.test(searchText)) {
                synonymTerms.push("electrical", "electronics", "electrician");
            }
            if (/\b(house|houses)\b/i.test(searchText)) {
                synonymTerms.push("villa", "annex");
            }
            if (/\bbikes?\b/i.test(searchText)) {
                synonymTerms.push("motorbike", "scooter");
            }

            const combinedRegex = [...new Set(synonymTerms)]
                .filter(Boolean)
                .map((term) => escapeRegex(term))
                .join("|");
            const escaped = escapeRegex(searchText);
            const searchOr = [
                { title: { $regex: combinedRegex || escaped, $options: "i" } },
                { description: { $regex: combinedRegex || escaped, $options: "i" } },
                { brand: { $regex: escaped, $options: "i" } },
                { model: { $regex: escaped, $options: "i" } },
                { location: { $regex: escaped, $options: "i" } },
                { category: { $regex: combinedRegex || escaped, $options: "i" } },
                { subCategory: { $regex: combinedRegex || escaped, $options: "i" } },
                { type: { $regex: `^${escaped}`, $options: "i" } },
                { propertyType: { $regex: `^${escaped}`, $options: "i" } },
                { companyName: { $regex: escaped, $options: "i" } },
                { businessName: { $regex: escaped, $options: "i" } },
            ];

            if (mongoose.connection.readyState === 1) {
                const matchedCategories = await Category.find({
                    status: "ACTIVE",
                    $or: [
                        { name: { $regex: combinedRegex || escaped, $options: "i" } },
                        { "subCategories.name": { $regex: combinedRegex || escaped, $options: "i" } },
                    ],
                })
                    .select("_id slug")
                    .lean();

                if (matchedCategories.length > 0) {
                    searchOr.push(
                        { categoryId: { $in: matchedCategories.map((c) => c._id) } },
                        { category: { $in: matchedCategories.map((c) => c.slug) } }
                    );
                }
            }

            filter.$or = searchOr;
        }

        let resolvedFilterCategoryDoc = null;
        if (category) {
            const { clause, categoryDoc } = await buildCategoryFilterClause(category);
            resolvedFilterCategoryDoc = categoryDoc;
            if (clause) {
                filter.$and = filter.$and || [];
                filter.$and.push(clause);
            }
        }

        if (subCategory) {
            const subClause = buildSubCategoryFilterClause(subCategory, resolvedFilterCategoryDoc);
            if (subClause) {
                filter.$and = filter.$and || [];
                filter.$and.push(subClause);
            }
        }

        if (location) {
            filter.location = { $regex: escapeRegex(String(location).trim()), $options: "i" };
        }

        if (minPrice !== undefined && minPrice !== "" || maxPrice !== undefined && maxPrice !== "") {
            filter.price = {};
            if (minPrice !== undefined && minPrice !== "") {
                filter.price.$gte = Number(minPrice);
            }
            if (maxPrice !== undefined && maxPrice !== "") {
                filter.price.$lte = Number(maxPrice);
            }
        }

        const sortMap = {
            newest: { publishedAt: -1, createdAt: -1 },
            oldest: { createdAt: 1 },
            price_asc: { price: 1, createdAt: -1 },
            price_desc: { price: -1, createdAt: -1 },
            most_viewed: { views: -1, createdAt: -1 },
        };
        const sortOption = sortMap[sort] || sortMap.newest;
        const cacheKey = `ads:list:${req.originalUrl || req.url || ""}`;
        const cachedPayload = getPublicCache(cacheKey);
        if (cachedPayload) {
            res.setHeader("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=120");
            return res.json(cachedPayload);
        }

        if (paginated === "true" || page !== undefined) {
            const pageNum = Math.max(Number(page) || 1, 1);
            const limitNum = Math.min(Math.max(Number(limit) || 12, 1), 60);
            const skip = (pageNum - 1) * limitNum;

            const [ads, total] = await Promise.all([
                applyPublicAdQueryOpts(Ad.find(filter), sortOption, { skip, limit: limitNum }),
                Ad.countDocuments(filter),
            ]);

            const payload = {
                success: true,
                ads,
                data: ads,
                total,
                page: pageNum,
                pages: Math.ceil(total / limitNum),
                count: ads.length,
            };
            setPublicCache(cacheKey, payload, 30_000);
            res.setHeader("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=120");
            return res.json(payload);
        }

        const listLimit = limit !== undefined ? Math.min(Math.max(Number(limit) || 60, 1), 100) : 100;
        const ads = await applyPublicAdQueryOpts(Ad.find(filter), sortOption, { limit: listLimit });

        setPublicCache(cacheKey, ads, 30_000);
        res.setHeader("Cache-Control", "public, max-age=15, s-maxage=30, stale-while-revalidate=120");
        res.json(ads);
    } catch (error) {
        console.error("GET ADS ERROR:", error);
        res.status(500).json({ message: "Server error" });
    }
};

// GET LIVE VIEW COUNT FOR AN AD
export const getAdViews = async (req, res) => {
    try {
        const adId = extractAdObjectId(req.params.id);
        const ad = await Ad.findById(adId).select("views status").lean();
        if (!ad) {
            return res.status(404).json({ success: false, message: "Ad not found" });
        }
        res.setHeader("Cache-Control", "no-store");
        res.json({
            success: true,
            views: Number(ad.views || 0),
        });
    } catch (error) {
        if (error.name === "CastError") {
            return res.status(404).json({ success: false, message: "Invalid advertisement ID" });
        }
        res.status(500).json({ success: false, message: "Server error" });
    }
};

// INCREMENT LIVE AD VIEW COUNT ATOMICALLY
export const incrementAdView = async (req, res) => {
    try {
        const adId = extractAdObjectId(req.params.id);
        const nextViews = await safeIncrementViews(adId);
        if (nextViews === null) {
            const exists = await Ad.findById(adId).select("views status").lean();
            if (!exists) {
                return res.status(404).json({ success: false, message: "Ad not found" });
            }
            res.setHeader("Cache-Control", "no-store");
            return res.json({ success: true, views: Number(exists.views || 0) });
        }
        res.setHeader("Cache-Control", "no-store");
        res.json({ success: true, views: nextViews });
    } catch (error) {
        if (error.name === "CastError") {
            return res.status(404).json({ success: false, message: "Invalid advertisement ID" });
        }
        res.status(500).json({ success: false, message: "Server error" });
    }
};

// GET SINGLE AD
export const getAdById = async (req, res) => {
    try {
        const adId = extractAdObjectId(req.params.id);
        const ad = await Ad.findById(adId)
            .populate("user", "firstName lastName phone area accountType businessName businessDescription profileImage createdAt");

        if (!ad) {
            return res.status(404).json({ message: "Ad not found" });
        }

        const isAdmin = Boolean(req.admin);
        const isOwner = Boolean(
            req.user &&
            ad.user &&
            ad.user._id.toString() === (req.user._id || req.user.id).toString()
        );

        const isPublic = PUBLIC_AD_STATUSES.includes(ad.status);

        if (!isAdmin && !isOwner && !isPublic) {
            return res.status(404).json({ message: "Advertisement is not available publicly" });
        }

        // Increment view count for direct public GET visits without noTrack=true
        if (isPublic && !isAdmin && req.query.noTrack !== "true") {
            const updatedViews = await safeIncrementViews(ad._id);
            if (updatedViews !== null) {
                ad.views = updatedViews;
            }
        }

        const categoryLookup = buildCategoryLookupQuery({
            category: ad.category,
            categoryId: ad.categoryId,
        });

        const [configuredAreas, categoryDoc, revisions] = await Promise.all([
            LocationArea.find({ status: "ACTIVE" }).lean(),
            categoryLookup ? Category.findOne(categoryLookup).lean() : Promise.resolve(null),
            isAdmin || isOwner
                ? AdRevision.find({ ad: ad._id }).sort({ createdAt: -1 }).lean()
                : Promise.resolve([]),
        ]);

        let resolvedCoordinates = null;
        let coordinatePrecision = "none";

        if (
            ad.coordinates &&
            Number.isFinite(ad.coordinates.lat) &&
            Number.isFinite(ad.coordinates.lng)
        ) {
            resolvedCoordinates = {
                lat: ad.coordinates.lat,
                lng: ad.coordinates.lng,
            };
            coordinatePrecision = "verified";
        } else if (ad.location) {
            const areaCoord = findAreaCoordinate(ad.location, configuredAreas);
            if (areaCoord) {
                resolvedCoordinates = {
                    lat: areaCoord.lat,
                    lng: areaCoord.lng,
                };
                coordinatePrecision = "approximate_area";
            }
        }

        const responseObj = ad.toObject();
        responseObj.views = Number(responseObj.views || 0);
        responseObj.resolvedCoordinates = resolvedCoordinates;
        responseObj.coordinatePrecision = coordinatePrecision;
        responseObj.categoryInfo = categoryDoc || null;
        if (isAdmin || isOwner) {
            responseObj.revisions = revisions;
            res.setHeader("Cache-Control", "no-store");
        } else {
            delete responseObj.moderationNotes;
            delete responseObj.moderationHistory;
            res.setHeader(
                "Cache-Control",
                req.query.noTrack === "true"
                    ? "public, max-age=20, s-maxage=60, stale-while-revalidate=180"
                    : "no-store"
            );
        }

        res.json(responseObj);
    } catch (error) {
        console.error("GET AD BY ID ERROR:", error);
        if (error.name === "CastError") {
            return res.status(404).json({ message: "Invalid advertisement ID" });
        }
        res.status(500).json({ message: "Server error" });
    }
};

// GET RELATED ADS
export const getRelatedAds = async (req, res) => {
    try {
        const current = await Ad.findById(req.params.id).select("category categoryId subCategory location user");
        if (!current) {
            return res.json([]);
        }

        const catOr = [];
        if (current.categoryId) {
            catOr.push({ categoryId: current.categoryId });
        }
        if (current.category) {
            catOr.push({ category: { $regex: `^${escapeRegex(current.category)}$`, $options: "i" } });
        }
        if (current.location) {
            catOr.push({ location: current.location });
        }

        let relatedQuery = Ad.find({
            _id: { $ne: current._id },
            status: { $in: PUBLIC_AD_STATUSES },
            ...(catOr.length > 0 ? { $or: catOr } : {}),
        });
        relatedQuery = applyPublicAdQueryOpts(relatedQuery, { publishedAt: -1, createdAt: -1 }, { limit: 8 });
        const related = await relatedQuery;

        res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=180");
        res.json(related);
    } catch (error) {
        console.error("GET RELATED ADS ERROR:", error);
        res.status(500).json({ message: "Server error" });
    }
};

// DELETE AD (Owner)
export const deleteAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);

        if (!ad) return res.status(404).json({ message: "Ad not found" });

        const ownerId = String(ad.user?._id || ad.user || "");
        const actorId = String(req.user?._id || req.user?.id || "");
        if (ownerId !== actorId) {
            return res.status(401).json({ message: "Not authorized" });
        }

        await ad.deleteOne();
        invalidatePublicCache(["ads"]);

        await ActivityLog.create({
            action: "AD_DELETED_BY_OWNER",
            actorType: "USER",
            user: req.user._id || req.user.id,
            ad: ad._id,
            description: `Advertisement deleted by owner: ${ad.title || ad._id}`,
        }).catch(() => {});

        res.json({ message: "Ad deleted" });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// GET MY ADS
export const getMyAds = async (req, res) => {
    try {
        const ads = await Ad.find({ user: req.user.id })
            .populate("user", "firstName lastName phone")
            .sort({ createdAt: -1 });

        res.json(ads);
    } catch (error) {
        console.error("GET MY ADS ERROR:", error);
        res.status(500).json({ message: "Server error" });
    }
};

// UPDATE AD (Owner)
export const updateAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id)
            .populate("user", "firstName lastName phone");

        if (!ad) {
            return res.status(404).json({ message: "Ad not found" });
        }

        const ownerId = String(ad.user?._id || ad.user || "");
        const actorId = String(req.user?._id || req.user?.id || "");
        if (ownerId !== actorId) {
            return res.status(401).json({ message: "Not authorized" });
        }

        if (ad.status === "suspended") {
            return res.status(403).json({
                message: "Suspended advertisements cannot be modified directly. Please contact support.",
            });
        }

        let images = Array.isArray(ad.images) ? [...ad.images] : [];

        if (req.body.removeImages) {
            const removeList = (Array.isArray(req.body.removeImages)
                ? req.body.removeImages
                : [req.body.removeImages]
            )
                .map((item) => String(item || "").trim())
                .filter(Boolean);

            if (removeList.length > 0) {
                images = images.filter(
                    (img) =>
                        !removeList.some(
                            (removeImg) => removeImg.includes(img) || img.includes(removeImg)
                        )
                );
            }
        }

        if (req.files?.length > 0) {
            const newImages = await extractUploadedImages(req.files);
            images = [...images, ...newImages];
        }

        if (req.body.price !== undefined && req.body.price !== "") {
            const parsedPrice = Number(req.body.price);
            if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
                return res.status(400).json({ message: "Price must be a valid non-negative number" });
            }
        }
        if (req.body.salary !== undefined && req.body.salary !== "") {
            const parsedSalary = Number(req.body.salary);
            if (!Number.isFinite(parsedSalary) || parsedSalary < 0) {
                return res.status(400).json({ message: "Salary must be a valid non-negative number" });
            }
        }

        const canQuerySettings =
            mongoose.connection.readyState === 1 ||
            Setting.findOne !== mongoose.Model.findOne;
        const settings = canQuerySettings
            ? await (async () => {
                  const q = Setting.findOne({ key: "platform_settings" });
                  return typeof q?.lean === "function" ? q.lean() : q;
              })()
            : null;
        const requireApprovalForEdits =
            !settings ||
            settings.requireApprovalForEditsInitialized !== true ||
            settings.requireApprovalForEdits !== false;
        const isExplicitDraft =
            req.body.isDraft === "true" ||
            req.body.isDraft === true ||
            req.body.status === "draft";
        const explicitResubmit = req.body.submitForReview === "true" || req.body.submitForReview === true;

        if (Array.isArray(req.body.category)) {
            req.body.category = req.body.category[req.body.category.length - 1];
        }
        if (Array.isArray(req.body.subCategory)) {
            req.body.subCategory = req.body.subCategory[req.body.subCategory.length - 1];
        }

        const hasCatChangeInput =
            req.body.category !== undefined ||
            req.body.categoryId !== undefined ||
            req.body.subCategory !== undefined ||
            req.body.subCategoryId !== undefined;

        const requestedCatStr = req.body.category !== undefined ? String(req.body.category).trim() : undefined;
        const requestedCatIdStr = req.body.categoryId !== undefined ? String(req.body.categoryId).trim() : undefined;
        const categoryChanged = Boolean(
            (requestedCatStr !== undefined && requestedCatStr.toLowerCase() !== String(ad.category || "").toLowerCase()) ||
            (requestedCatIdStr && String(ad.categoryId || "") !== requestedCatIdStr)
        );

        let nextCategory = requestedCatStr !== undefined ? requestedCatStr : ad.category;
        let nextCategoryId =
            requestedCatIdStr !== undefined
                ? requestedCatIdStr || null
                : categoryChanged || requestedCatStr !== undefined
                    ? null
                    : ad.categoryId || null;
        let nextSubCategory =
            req.body.subCategory !== undefined
                ? String(req.body.subCategory).trim()
                : categoryChanged
                    ? ""
                    : ad.subCategory || "";
        let nextSubCategoryId =
            req.body.subCategoryId !== undefined
                ? String(req.body.subCategoryId).trim() || null
                : categoryChanged || req.body.subCategory !== undefined
                    ? null
                    : ad.subCategoryId || null;

        if (mongoose.connection.readyState === 1 && hasCatChangeInput) {
            const isCustomSub =
                parseBooleanFlag(req.body.isCustomSubCategory) ||
                (!categoryChanged &&
                    req.body.subCategory === undefined &&
                    Boolean(ad.subCategory) &&
                    !ad.subCategoryId);
            const catResolution = await resolveCategoryAndSubCategory({
                category: nextCategory,
                categoryId: nextCategoryId,
                subCategory: nextSubCategory,
                subCategoryId: nextSubCategoryId,
                isCustomSubCategory: isCustomSub,
                requireActive: categoryChanged,
            });
            if (catResolution.error) {
                return res.status(catResolution.statusCode || 400).json({ message: catResolution.error });
            }
            nextCategory = catResolution.categorySlug;
            nextCategoryId = catResolution.categoryDoc._id;
            nextSubCategory = catResolution.subCategoryName;
            nextSubCategoryId = catResolution.subCategoryDoc?._id || null;
        }

        const proposedFields = {
            title: req.body.title !== undefined ? req.body.title : ad.title,
            price: req.body.price !== undefined && req.body.price !== "" ? Number(req.body.price) : ad.price,
            category: nextCategory,
            categoryId: nextCategoryId,
            condition: req.body.condition !== undefined ? req.body.condition : ad.condition,
            type: req.body.type !== undefined ? req.body.type : ad.type,
            brand: req.body.brand !== undefined ? req.body.brand : ad.brand,
            model: req.body.model !== undefined ? req.body.model : ad.model,
            year: req.body.year !== undefined ? req.body.year : ad.year,
            mileage: req.body.mileage !== undefined ? req.body.mileage : ad.mileage,
            engine: req.body.engine !== undefined ? req.body.engine : ad.engine,
            description: req.body.description !== undefined ? req.body.description : ad.description,
            location: req.body.location !== undefined ? req.body.location : ad.location,
            warranty: req.body.warranty !== undefined ? req.body.warranty : ad.warranty,
            petType: req.body.petType !== undefined ? req.body.petType : ad.petType,
            gender: req.body.gender !== undefined ? req.body.gender : ad.gender,
            breed: req.body.breed !== undefined ? req.body.breed : ad.breed,
            age: req.body.age !== undefined ? req.body.age : ad.age,
            healthCondition: req.body.healthCondition !== undefined ? req.body.healthCondition : ad.healthCondition,
            vaccinated: req.body.vaccinated !== undefined ? req.body.vaccinated : ad.vaccinated,
            trained: req.body.trained !== undefined ? req.body.trained : ad.trained,
            propertyType: req.body.propertyType !== undefined ? req.body.propertyType : ad.propertyType,
            landSize: req.body.landSize !== undefined ? req.body.landSize : ad.landSize,
            houseSize: req.body.houseSize !== undefined ? req.body.houseSize : ad.houseSize,
            bedrooms: req.body.bedrooms !== undefined ? req.body.bedrooms : ad.bedrooms,
            bathrooms: req.body.bathrooms !== undefined ? req.body.bathrooms : ad.bathrooms,
            shopSize: req.body.shopSize !== undefined ? req.body.shopSize : ad.shopSize,
            parking: req.body.parking !== undefined ? req.body.parking : ad.parking,
            purpose: req.body.purpose !== undefined ? req.body.purpose : ad.purpose,
            companyName: req.body.companyName !== undefined ? req.body.companyName : ad.companyName,
            jobType: req.body.jobType !== undefined ? req.body.jobType : ad.jobType,
            salary:
                req.body.salary !== undefined
                    ? req.body.salary !== ""
                        ? Number(req.body.salary)
                        : null
                    : ad.salary,
            whatsappNumber: req.body.whatsappNumber !== undefined ? req.body.whatsappNumber : ad.whatsappNumber,
            contactNumber: req.body.contactNumber !== undefined ? req.body.contactNumber : ad.contactNumber,
            subCategory: nextSubCategory,
            subCategoryId: nextSubCategoryId,
            businessName: req.body.businessName !== undefined ? req.body.businessName : ad.businessName,
            customAttributes:
                req.body.customAttributes !== undefined
                    ? parseJsonMaybe(req.body.customAttributes, ad.customAttributes)
                    : ad.customAttributes,
            images,
            image: images[0] || null,
        };

        if (req.body.negotiable !== undefined) {
            proposedFields.negotiable = parseBooleanFlag(req.body.negotiable);
        }

        if (!isDigitalCategorySlug(nextCategory)) {
            proposedFields.instantDelivery = false;
        } else if (req.body.instantDelivery !== undefined) {
            proposedFields.instantDelivery = parseBooleanFlag(req.body.instantDelivery);
        }

        if (req.body.coordinates !== undefined) {
            const parsedCoords = parseJsonMaybe(req.body.coordinates, null);
            if (parsedCoords && Number.isFinite(Number(parsedCoords.lat)) && Number.isFinite(Number(parsedCoords.lng))) {
                proposedFields.coordinates = { lat: Number(parsedCoords.lat), lng: Number(parsedCoords.lng) };
                proposedFields.coordinateSource = "verified";
            }
        }

        const actorName =
            [req.user.firstName, req.user.lastName].filter(Boolean).join(" ").trim() ||
            req.user.phone;

        const previousStatus = ad.status;
        const wasLiveOrPublished = PUBLIC_AD_STATUSES.includes(previousStatus);
        const wasInReviewQueue = ["pending", "pending_review"].includes(previousStatus);
        const wasCorrectionOrRejectedOrDraft = ["draft", "correction_requested", "rejected"].includes(previousStatus);

        Object.assign(ad, proposedFields);

        let movedToReview = false;
        if (isExplicitDraft && previousStatus === "draft") {
            ad.status = "draft";
        } else if (
            (wasLiveOrPublished && (requireApprovalForEdits || explicitResubmit)) ||
            wasInReviewQueue ||
            wasCorrectionOrRejectedOrDraft ||
            explicitResubmit
        ) {
            ad.status = "pending_review";
            ad.publishAt = null;
            ad.rejectionReason = "";
            ad.correctionNote = "";
            movedToReview = true;
        }

        if (!Array.isArray(ad.moderationHistory)) {
            ad.moderationHistory = [];
        }

        ad.moderationHistory.push({
            action: movedToReview
                ? wasLiveOrPublished || wasInReviewQueue
                    ? "EDITED_FOR_REVIEW"
                    : "RESUBMITTED_FOR_REVIEW"
                : "EDITED",
            fromStatus: previousStatus,
            toStatus: ad.status,
            note: movedToReview
                ? wasLiveOrPublished
                    ? "Advertisement edited by owner and sent to admin review before publishing"
                    : "Advertisement edited and sent for admin review"
                : "Advertisement updated by owner",
            actorType: "USER",
            actorId: req.user._id || req.user.id,
            actorName,
        });

        await ad.save();

        if (
            previousStatus === "edit_pending" &&
            (mongoose.connection.readyState === 1 || AdRevision.updateMany !== mongoose.Model.updateMany)
        ) {
            await AdRevision.updateMany(
                { ad: ad._id, status: "PENDING" },
                { $set: { status: "REJECTED", rejectionReason: "Superseded by newer advertisement edit" } }
            ).catch(() => {});
        }

        await ActivityLog.create({
            action: movedToReview ? "AD_EDITED_FOR_REVIEW" : "AD_EDITED",
            actorType: "USER",
            user: req.user._id || req.user.id,
            ad: ad._id,
            description: `${movedToReview ? "Edited advertisement sent for admin review" : "Advertisement updated by owner"}: ${ad.title || ad.propertyType || ad._id}`,
        }).catch(() => {});

        let adminSmsNotification = null;
        if (movedToReview) {
            await Notification.create({
                user: req.user._id || req.user.id,
                ad: ad._id,
                type: "AD_SUBMITTED",
                title: "Edited Advertisement Sent for Review",
                message: `Your edited advertisement "${ad.title || ad.propertyType || "Listing"}" has been sent for admin review before publishing.`,
            }).catch(() => {});

            adminSmsNotification = await notifyAllActiveAdminsAdForReview(ad, {
                isResubmission: true,
                isEdit: true,
            });
        }

        const responseAd = typeof ad.toObject === "function" ? ad.toObject() : { ...ad };
        invalidatePublicCache(["ads"]);
        res.json({
            ...responseAd,
            sentForReview: movedToReview,
            ...(adminSmsNotification ? { adminSmsNotification } : {}),
        });
    } catch (error) {
        console.error("UPDATE AD ERROR:", error);
        res.status(500).json({ message: error.message });
    }
};

// SUBMIT DRAFT / CORRECTION AD FOR REVIEW
export const submitAdForReview = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) {
            return res.status(404).json({ success: false, message: "Ad not found" });
        }
        const ownerId = String(ad.user?._id || ad.user || "");
        const actorId = String(req.user?._id || req.user?.id || "");
        if (ownerId !== actorId) {
            return res.status(403).json({ success: false, message: "Not authorized" });
        }

        if (ad.status === "suspended") {
            return res.status(403).json({
                success: false,
                message: "Suspended advertisements cannot be resubmitted directly. Please contact support.",
            });
        }
        if (["published", "approved"].includes(ad.status)) {
            return res.status(400).json({
                success: false,
                message: "Advertisement is already approved or published",
            });
        }

        const fromStatus = ad.status;
        ad.status = "pending_review";
        ad.moderationHistory.push({
            action: "SUBMITTED_FOR_REVIEW",
            fromStatus,
            toStatus: "pending_review",
            note: "Submitted by advertiser for moderation review",
            actorType: "USER",
            actorId: req.user._id || req.user.id,
            actorName: [req.user.firstName, req.user.lastName].filter(Boolean).join(" ").trim() || req.user.phone,
        });
        await ad.save();

        await Notification.create({
            user: req.user._id || req.user.id,
            ad: ad._id,
            type: "AD_SUBMITTED",
            title: "Submitted for Review",
            message: `Your advertisement "${ad.title || "Listing"}" is now pending admin review.`,
        }).catch(() => {});

        await notifyAllActiveAdminsAdForReview(ad, {
            isResubmission: fromStatus !== "draft",
            isEdit: ["correction_requested", "rejected"].includes(fromStatus),
        });

        invalidatePublicCache(["ads"]);
        res.json({ success: true, message: "Advertisement submitted for review", ad });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// GET ADS BY USER
export const getAdsByUser = async (req, res) => {
    try {
        let userAdsQuery = Ad.find({
            user: req.params.userId,
            status: { $in: PUBLIC_AD_STATUSES },
        });
        userAdsQuery = applyPublicAdQueryOpts(userAdsQuery, { createdAt: -1 });
        const ads = await userAdsQuery;

        res.setHeader("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=180");
        res.json(ads);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// REPORT ADVERTISEMENT
export const reportAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);
        if (!ad) {
            return res.status(404).json({ success: false, message: "Advertisement not found" });
        }

        const { reason, details, reporterName, reporterPhone } = req.body;
        if (!reason || !String(reason).trim()) {
            return res.status(400).json({ success: false, message: "Report reason is required" });
        }

        const report = await Report.create({
            ad: ad._id,
            reporterUser: req.user ? req.user._id || req.user.id : null,
            reporterName:
                reporterName?.trim() ||
                (req.user ? `${req.user.firstName || ""} ${req.user.lastName || ""}`.trim() : "") ||
                "Visitor",
            reporterPhone: reporterPhone?.trim() || req.user?.phone || "",
            reason: String(reason).trim(),
            details: details ? String(details).trim() : "",
            status: "OPEN",
        });

        await ActivityLog.create({
            action: "AD_REPORTED",
            actorType: req.user ? "USER" : "SYSTEM",
            user: req.user ? req.user._id || req.user.id : null,
            ad: ad._id,
            description: `Advertisement reported for "${report.reason}": ${ad.title || ad._id}`,
        }).catch(() => {});

        res.status(201).json({
            success: true,
            message: "Thank you. Your report has been submitted to our moderation team.",
            report,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
