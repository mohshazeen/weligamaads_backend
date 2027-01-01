import Banner from "../models/Banner.js";
import ActivityLog from "../models/ActivityLog.js";
import { getPublicCache, setPublicCache, invalidatePublicCache } from "../utils/publicCache.js";

const parseOptionalDate = (d, endOfDay = false) => {
    if (!d) return null;
    const raw = String(d).trim();
    if (!raw) return null;
    if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const dt = new Date(`${raw}T23:59:59.999Z`);
        return Number.isNaN(dt.getTime()) ? undefined : dt;
    }
    const dt = new Date(raw);
    return Number.isNaN(dt.getTime()) ? undefined : dt;
};

const sanitizeBannerLink = (raw) => {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    if (/^\/(?!\/)/.test(trimmed)) return trimmed;
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    return null;
};

const formatBanner = (banner) => {
    const desktop = banner.desktopImage || banner.image || "";
    return {
        ...banner,
        desktopImage: desktop,
        image: desktop,
        mobileImage: banner.mobileImage || "",
    };
};

export const getPublicBanners = async (req, res) => {
    try {
        const cached = getPublicCache("banners:public");
        if (cached) {
            res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
            return res.json({
                success: true,
                banners: cached,
            });
        }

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

        res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
        res.json({
            success: true,
            banners: formatted,
        });
    } catch (error) {
        console.error("Get public banners error:", error);
        res.status(500).json({ success: false, message: "Unable to load banners." });
    }
};

export const getAdminBanners = async (req, res) => {
    try {
        const banners = await Banner.find()
            .sort({ sortOrder: 1, createdAt: -1 })
            .lean();

        res.json({
            success: true,
            banners: banners.map(formatBanner),
        });
    } catch (error) {
        console.error("Get admin banners error:", error);
        res.status(500).json({ success: false, message: "Unable to load banners." });
    }
};

export const createBanner = async (req, res) => {
    try {
        const {
            label,
            title,
            subtitle,
            description,
            buttonText,
            buttonLink,
            status,
            sortOrder,
            startDate,
            endDate,
            desktopImageUrl,
            mobileImageUrl,
        } = req.body;

        const desktopFile = req.files?.desktopImage?.[0];
        const mobileFile = req.files?.mobileImage?.[0];

        const desktopImage = desktopFile?.path || desktopImageUrl?.trim() || "";
        const mobileImage = mobileFile?.path || mobileImageUrl?.trim() || "";

        if (!desktopImage) {
            return res.status(400).json({
                success: false,
                message: "Desktop banner image is required.",
            });
        }

        const safeLink = sanitizeBannerLink(buttonLink);
        if (safeLink === null) {
            return res.status(400).json({
                success: false,
                message: "Banner link must start with /, http://, or https://.",
            });
        }

        const parsedStart = parseOptionalDate(startDate, false);
        const parsedEnd = parseOptionalDate(endDate, true);
        if (parsedStart === undefined || parsedEnd === undefined) {
            return res.status(400).json({
                success: false,
                message: "Invalid banner start or expiry date.",
            });
        }
        if (parsedStart && parsedEnd && parsedEnd < parsedStart) {
            return res.status(400).json({
                success: false,
                message: "Banner expiry date must be on or after the start date.",
            });
        }

        const banner = await Banner.create({
            label: label?.trim() || "",
            title: title?.trim() || "",
            subtitle: subtitle?.trim() || "",
            description: description?.trim() || "",
            image: desktopImage,
            desktopImage,
            mobileImage,
            buttonText: buttonText?.trim() || "",
            buttonLink: safeLink,
            status: status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
            sortOrder: Number.isFinite(Number(sortOrder)) ? Number(sortOrder) : 0,
            startDate: parsedStart,
            endDate: parsedEnd,
            createdBy: req.admin?._id || null,
        });

        await ActivityLog.create({
            action: "BANNER_CREATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Created banner: ${banner.title || banner.label || banner._id}`,
            metadata: { bannerId: banner._id },
        }).catch(() => {});

        invalidatePublicCache(["banners"]);
        res.status(201).json({
            success: true,
            message: "Banner created successfully.",
            banner: formatBanner(banner.toObject()),
        });
    } catch (error) {
        console.error("Create banner error:", error);
        res.status(500).json({ success: false, message: "Unable to create banner." });
    }
};

export const updateBanner = async (req, res) => {
    try {
        const banner = await Banner.findById(req.params.id);
        if (!banner) {
            return res.status(404).json({ success: false, message: "Banner not found." });
        }

        const {
            label,
            title,
            subtitle,
            description,
            buttonText,
            buttonLink,
            status,
            sortOrder,
            startDate,
            endDate,
            clearMobileImage,
        } = req.body;

        if (title !== undefined) banner.title = title.trim();
        if (label !== undefined) banner.label = label.trim();
        if (subtitle !== undefined) banner.subtitle = subtitle.trim();
        if (description !== undefined) banner.description = description.trim();
        if (buttonText !== undefined) banner.buttonText = buttonText.trim();
        if (buttonLink !== undefined) {
            const safeLink = sanitizeBannerLink(buttonLink);
            if (safeLink === null) {
                return res.status(400).json({
                    success: false,
                    message: "Banner link must start with /, http://, or https://.",
                });
            }
            banner.buttonLink = safeLink;
        }
        if (status !== undefined) banner.status = status === "INACTIVE" ? "INACTIVE" : "ACTIVE";
        if (sortOrder !== undefined) banner.sortOrder = Number.isFinite(Number(sortOrder)) ? Number(sortOrder) : 0;
        if (startDate !== undefined) {
            const parsedStart = parseOptionalDate(startDate, false);
            if (parsedStart === undefined) {
                return res.status(400).json({ success: false, message: "Invalid start date." });
            }
            banner.startDate = parsedStart;
        }
        if (endDate !== undefined) {
            const parsedEnd = parseOptionalDate(endDate, true);
            if (parsedEnd === undefined) {
                return res.status(400).json({ success: false, message: "Invalid expiry date." });
            }
            banner.endDate = parsedEnd;
        }
        if (banner.startDate && banner.endDate && banner.endDate < banner.startDate) {
            return res.status(400).json({
                success: false,
                message: "Banner expiry date must be on or after the start date.",
            });
        }

        const desktopFile = req.files?.desktopImage?.[0];
        if (desktopFile) {
            banner.desktopImage = desktopFile.path;
            banner.image = desktopFile.path;
        }

        const mobileFile = req.files?.mobileImage?.[0];
        if (mobileFile) {
            banner.mobileImage = mobileFile.path;
        } else if (clearMobileImage === "true" || clearMobileImage === true) {
            banner.mobileImage = "";
        }

        banner.updatedBy = req.admin?._id || null;
        await banner.save();

        await ActivityLog.create({
            action: "BANNER_UPDATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Updated banner: ${banner.title || banner.label || banner._id}`,
            metadata: { bannerId: banner._id },
        }).catch(() => {});

        invalidatePublicCache(["banners"]);
        res.json({
            success: true,
            message: "Banner updated successfully.",
            banner: formatBanner(banner.toObject()),
        });
    } catch (error) {
        console.error("Update banner error:", error);
        res.status(500).json({ success: false, message: "Unable to update banner." });
    }
};

export const changeBannerStatus = async (req, res) => {
    try {
        const banner = await Banner.findById(req.params.id);
        if (!banner) {
            return res.status(404).json({ success: false, message: "Banner not found." });
        }

        const status = req.body.status === "INACTIVE" ? "INACTIVE" : "ACTIVE";
        banner.status = status;
        banner.updatedBy = req.admin?._id || null;
        await banner.save();

        await ActivityLog.create({
            action: "BANNER_STATUS_CHANGED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Changed banner "${banner.title || banner._id}" status to ${status}`,
            metadata: { bannerId: banner._id, status },
        }).catch(() => {});

        invalidatePublicCache(["banners"]);
        res.json({
            success: true,
            message: `Banner ${status.toLowerCase()} successfully.`,
            banner: formatBanner(banner.toObject()),
        });
    } catch (error) {
        console.error("Change banner status error:", error);
        res.status(500).json({ success: false, message: "Unable to change banner status." });
    }
};

export const deleteBanner = async (req, res) => {
    try {
        const banner = await Banner.findById(req.params.id);
        if (!banner) {
            return res.status(404).json({ success: false, message: "Banner not found." });
        }

        await Banner.deleteOne({ _id: banner._id });

        await ActivityLog.create({
            action: "BANNER_DELETED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Deleted banner: ${banner.title || banner._id}`,
            metadata: { bannerId: banner._id },
        }).catch(() => {});

        invalidatePublicCache(["banners"]);
        res.json({
            success: true,
            message: "Banner deleted successfully.",
        });
    } catch (error) {
        console.error("Delete banner error:", error);
        res.status(500).json({ success: false, message: "Unable to delete banner." });
    }
};
