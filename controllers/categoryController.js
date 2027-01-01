import mongoose from "mongoose";
import Category from "../models/Category.js";
import CategoryAttribute from "../models/CategoryAttribute.js";
import Ad from "../models/Ad.js";
import ActivityLog from "../models/ActivityLog.js";
import { PUBLIC_AD_STATUSES } from "./adController.js";
import {
    toSlug,
    escapeRegex,
    aggregateCategoryCounts,
    resolveCategoryAndSubCategory,
    sanitizeCategoryIcon,
    sortCategoriesWithOtherLast,
} from "../utils/categoryHelper.js";
import { getPublicCache, setPublicCache, invalidatePublicCache } from "../utils/publicCache.js";

export { toSlug, escapeRegex, resolveCategoryAndSubCategory };

const parseSubCategoriesInput = (subCategories) => {
    let parsedSubs = subCategories;
    if (typeof subCategories === "string") {
        parsedSubs = subCategories.trim() ? JSON.parse(subCategories) : [];
    }
    if (!Array.isArray(parsedSubs)) return [];

    const seenSlugs = new Set();
    const normalized = [];

    parsedSubs.forEach((sub, idx) => {
        const rawName = typeof sub === "string" ? sub : sub?.name;
        const cleanName = String(rawName || "").trim();
        if (!cleanName) return;

        const baseSlug = toSlug(typeof sub === "object" ? sub.slug || cleanName : cleanName) || `sub-${idx + 1}`;
        let uniqueSlug = baseSlug;
        let suffix = 2;
        while (seenSlugs.has(uniqueSlug)) {
            uniqueSlug = `${baseSlug}-${suffix}`;
            suffix += 1;
        }
        seenSlugs.add(uniqueSlug);

        const entry = {
            name: cleanName,
            slug: uniqueSlug,
            status: typeof sub === "object" && sub.status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
            sortOrder: typeof sub === "object" && Number.isFinite(Number(sub.sortOrder))
                ? Number(sub.sortOrder)
                : idx + 1,
        };

        if (typeof sub === "object" && sub._id && mongoose.Types.ObjectId.isValid(String(sub._id))) {
            entry._id = sub._id;
        }

        normalized.push(entry);
    });

    return normalized;
};

export const getPublicCategories = async (req, res) => {
    try {
        const cached = getPublicCache("categories:public");
        if (cached) {
            res.setHeader("Cache-Control", "public, max-age=60, s-maxage=180, stale-while-revalidate=600");
            return res.json({
                success: true,
                categories: cached,
                data: cached,
            });
        }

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
                    .sort((a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || String(a.name).localeCompare(String(b.name)));

                return {
                    ...cat,
                    icon: sanitizeCategoryIcon(cat.icon, cat.slug, cat.name),
                    subCategories: activeSubs,
                    adCount: countById[String(cat._id)] || 0,
                };
            })
        );

        setPublicCache("categories:public", enriched, 120_000);
        res.setHeader("Cache-Control", "public, max-age=60, s-maxage=180, stale-while-revalidate=600");
        res.json({
            success: true,
            categories: enriched,
            data: enriched,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to get categories" });
    }
};

export const getAdminCategories = async (req, res) => {
    try {
        const search = String(req.query.search || "").trim().toLowerCase();

        const [categories, totalCounts, publicCounts] = await Promise.all([
            Category.find().sort({ sortOrder: 1, name: 1 }).lean(),
            Ad.aggregate([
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

        const totalMap = aggregateCategoryCounts(totalCounts, categories);
        const publicMap = aggregateCategoryCounts(publicCounts, categories);

        let enriched = sortCategoriesWithOtherLast(
            categories.map((cat) => ({
                ...cat,
                icon: sanitizeCategoryIcon(cat.icon, cat.slug, cat.name),
                subCategories: [...(cat.subCategories || [])].sort(
                    (a, b) => (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0) || String(a.name).localeCompare(String(b.name))
                ),
                adCount: totalMap[String(cat._id)] || 0,
                publicAdCount: publicMap[String(cat._id)] || 0,
            }))
        );

        if (search) {
            enriched = enriched.filter(
                (cat) =>
                    cat.name.toLowerCase().includes(search) ||
                    cat.slug.toLowerCase().includes(search) ||
                    String(cat.description || "").toLowerCase().includes(search) ||
                    (cat.subCategories || []).some((s) => String(s.name || "").toLowerCase().includes(search))
            );
        }

        res.json({
            success: true,
            categories: enriched,
            data: enriched,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to get categories" });
    }
};

export const createCategory = async (req, res) => {
    try {
        const { name, slug, description, icon, image, subCategories, sortOrder, status } = req.body;
        if (!name || !String(name).trim()) {
            return res.status(400).json({ success: false, message: "Category name is required" });
        }

        const formattedName = String(name).trim();
        const formattedSlug = toSlug(slug || formattedName);
        if (!formattedSlug) {
            return res.status(400).json({ success: false, message: "Valid category name or slug is required" });
        }

        const exists = await Category.findOne({
            $or: [
                { name: { $regex: `^${escapeRegex(formattedName)}$`, $options: "i" } },
                { slug: formattedSlug },
            ],
        });
        if (exists) {
            return res.status(409).json({ success: false, message: "Category name or slug already exists" });
        }

        let normalizedSubs = [];
        if (subCategories !== undefined) {
            try {
                normalizedSubs = parseSubCategoriesInput(subCategories);
            } catch {
                return res.status(400).json({ success: false, message: "Invalid subCategories JSON" });
            }
        }

        const category = await Category.create({
            name: formattedName,
            slug: formattedSlug,
            description: description ? String(description).trim() : "",
            icon: sanitizeCategoryIcon(icon, formattedSlug, formattedName),
            image: req.file?.path || image || "",
            status: status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
            sortOrder: Number(sortOrder) || 0,
            subCategories: normalizedSubs,
        });

        await ActivityLog.create({
            action: "CATEGORY_CREATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Category created: ${category.name}`,
            metadata: { categoryId: category._id },
        }).catch(() => {});

        invalidatePublicCache(["categories"]);
        res.status(201).json({ success: true, message: "Category created successfully", category });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Category name or slug already exists" });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to create category" });
    }
};

export const updateCategory = async (req, res) => {
    try {
        const category = await Category.findById(req.params.id);
        if (!category) {
            return res.status(404).json({ success: false, message: "Category not found" });
        }

        const { name, slug, description, icon, image, removeImage, subCategories, status, sortOrder } = req.body;

        const nextName = name !== undefined ? String(name).trim() : category.name;
        if (!nextName) {
            return res.status(400).json({ success: false, message: "Category name cannot be empty" });
        }
        const nextSlug = slug !== undefined && String(slug).trim() ? toSlug(slug) : category.slug;

        if (name !== undefined || (slug !== undefined && String(slug).trim())) {
            const duplicate = await Category.findOne({
                _id: { $ne: category._id },
                $or: [
                    { name: { $regex: `^${escapeRegex(nextName)}$`, $options: "i" } },
                    { slug: nextSlug },
                ],
            });
            if (duplicate) {
                return res.status(409).json({ success: false, message: "Another category already uses this name or slug" });
            }
        }

        category.name = nextName;
        category.slug = nextSlug;
        if (description !== undefined) category.description = String(description).trim();
        if (icon !== undefined) category.icon = sanitizeCategoryIcon(icon, nextSlug, nextName);
        if (req.file?.path) {
            category.image = req.file.path;
        } else if (removeImage === true || removeImage === "true") {
            category.image = "";
        } else if (image !== undefined) {
            category.image = image;
        }
        if (status !== undefined) {
            category.status = status === "INACTIVE" ? "INACTIVE" : "ACTIVE";
        }
        if (sortOrder !== undefined) category.sortOrder = Number(sortOrder) || 0;

        if (subCategories !== undefined) {
            try {
                category.subCategories = parseSubCategoriesInput(subCategories);
            } catch {
                return res.status(400).json({ success: false, message: "Invalid subCategories JSON" });
            }
        }

        await category.save();

        await ActivityLog.create({
            action: "CATEGORY_UPDATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Category updated: ${category.name}`,
            metadata: { categoryId: category._id },
        }).catch(() => {});

        invalidatePublicCache(["categories"]);
        res.json({ success: true, message: "Category updated successfully", category });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Category name or slug already exists" });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to update category" });
    }
};

export const deleteCategory = async (req, res) => {
    try {
        const category = await Category.findById(req.params.id);
        if (!category) {
            return res.status(404).json({ success: false, message: "Category not found" });
        }

        if (req.query.mode === "deactivate") {
            category.status = "INACTIVE";
            await category.save();

            await ActivityLog.create({
                action: "CATEGORY_DEACTIVATED",
                actorType: "ADMIN",
                admin: req.admin?._id || null,
                description: `Category deactivated: ${category.name}`,
                metadata: { categoryId: category._id },
            }).catch(() => {});

            invalidatePublicCache(["categories"]);
            return res.json({ success: true, message: "Category deactivated successfully", category });
        }

        const adCount = await Ad.countDocuments({
            $or: [
                { categoryId: category._id },
                { category: { $regex: `^${escapeRegex(category.slug)}$`, $options: "i" } },
                { category: { $regex: `^${escapeRegex(category.name)}$`, $options: "i" } },
            ],
        });

        if (adCount > 0) {
            return res.status(409).json({
                success: false,
                message: `Cannot delete "${category.name}" because ${adCount} advertisement(s) use this category. Deactivate it instead.`,
            });
        }

        await Category.deleteOne({ _id: category._id });

        await ActivityLog.create({
            action: "CATEGORY_DELETED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Category deleted: ${category.name}`,
            metadata: { categoryId: category._id, slug: category.slug },
        }).catch(() => {});

        invalidatePublicCache(["categories"]);
        res.json({ success: true, deleted: true, message: "Category deleted successfully" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete category" });
    }
};

// ========================================
// DYNAMIC CATEGORY ATTRIBUTES
// ========================================

export const getPublicAttributes = async (req, res) => {
    try {
        const { categorySlug, subCategory } = req.query;
        const filter = { status: "ACTIVE" };

        if (categorySlug) {
            filter.categorySlug = { $in: ["all", String(categorySlug).toLowerCase().trim()] };
        }

        let attributes = await CategoryAttribute.find(filter)
            .sort({ sortOrder: 1, label: 1 })
            .lean();

        if (subCategory) {
            const subLower = String(subCategory).toLowerCase().trim();
            attributes = attributes.filter(
                (attr) => !attr.subCategory || attr.subCategory.toLowerCase().trim() === subLower
            );
        }

        res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
        res.json({ success: true, attributes });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load attributes" });
    }
};

export const getAdminAttributes = async (req, res) => {
    try {
        const filter = {};
        if (req.query.categorySlug) {
            filter.categorySlug = String(req.query.categorySlug).toLowerCase().trim();
        }
        const attributes = await CategoryAttribute.find(filter)
            .sort({ categorySlug: 1, sortOrder: 1, label: 1 })
            .lean();
        res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
        res.json({ success: true, attributes });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load attributes" });
    }
};

export const createAttribute = async (req, res) => {
    try {
        const { categorySlug, subCategory, key, label, fieldType, options, placeholder, required, sortOrder, status } = req.body;

        if (!categorySlug || !label) {
            return res.status(400).json({ success: false, message: "Category and label are required" });
        }

        const formattedKey = (key || label)
            .trim()
            .replace(/[^a-zA-Z0-9]+(.)/g, (_, chr) => chr.toUpperCase())
            .replace(/[^a-zA-Z0-9]/g, "")
            .replace(/^[A-Z]/, (c) => c.toLowerCase());

        if (!formattedKey) {
            return res.status(400).json({ success: false, message: "Invalid attribute key" });
        }

        const parsedOptions = Array.isArray(options)
            ? options.map((o) => String(o).trim()).filter(Boolean)
            : typeof options === "string"
                ? options.split(",").map((o) => o.trim()).filter(Boolean)
                : [];

        const attribute = await CategoryAttribute.create({
            categorySlug: String(categorySlug).toLowerCase().trim(),
            subCategory: subCategory ? String(subCategory).trim() : "",
            key: formattedKey,
            label: String(label).trim(),
            fieldType: fieldType || "text",
            options: parsedOptions,
            placeholder: placeholder ? String(placeholder).trim() : "",
            required: Boolean(required),
            sortOrder: Number(sortOrder) || 0,
            status: status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
        });

        await ActivityLog.create({
            action: "ATTRIBUTE_CREATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Custom attribute "${attribute.label}" added to ${attribute.categorySlug}`,
        }).catch(() => {});

        res.status(201).json({ success: true, message: "Attribute created", attribute });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                message: "An attribute with this key already exists for that category",
            });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to create attribute" });
    }
};

export const updateAttribute = async (req, res) => {
    try {
        const attribute = await CategoryAttribute.findById(req.params.id);
        if (!attribute) {
            return res.status(404).json({ success: false, message: "Attribute not found" });
        }

        const { categorySlug, subCategory, label, fieldType, options, placeholder, required, sortOrder, status } = req.body;

        if (categorySlug !== undefined) attribute.categorySlug = String(categorySlug).toLowerCase().trim();
        if (subCategory !== undefined) attribute.subCategory = String(subCategory).trim();
        if (label !== undefined) attribute.label = String(label).trim();
        if (fieldType !== undefined) attribute.fieldType = fieldType;
        if (options !== undefined) {
            attribute.options = Array.isArray(options)
                ? options.map((o) => String(o).trim()).filter(Boolean)
                : String(options).split(",").map((o) => o.trim()).filter(Boolean);
        }
        if (placeholder !== undefined) attribute.placeholder = String(placeholder).trim();
        if (required !== undefined) attribute.required = Boolean(required);
        if (sortOrder !== undefined) attribute.sortOrder = Number(sortOrder) || 0;
        if (status !== undefined) attribute.status = status === "INACTIVE" ? "INACTIVE" : "ACTIVE";

        await attribute.save();

        await ActivityLog.create({
            action: "ATTRIBUTE_UPDATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Custom attribute "${attribute.label}" updated`,
        }).catch(() => {});

        res.json({ success: true, message: "Attribute updated", attribute });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || "Failed to update attribute" });
    }
};

export const deleteAttribute = async (req, res) => {
    try {
        const deleted = await CategoryAttribute.findByIdAndDelete(req.params.id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: "Attribute not found" });
        }

        await ActivityLog.create({
            action: "ATTRIBUTE_DELETED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Custom attribute "${deleted.label}" deleted`,
        }).catch(() => {});

        res.json({ success: true, message: "Attribute deleted" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete attribute" });
    }
};
