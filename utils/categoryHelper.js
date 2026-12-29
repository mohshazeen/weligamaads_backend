import mongoose from "mongoose";
import Category from "../models/Category.js";

export const toSlug = (val) =>
    String(val || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

export const escapeRegex = (val) =>
    String(val || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const buildCategoryLookupQuery = ({ category, categoryId } = {}) => {
    const clauses = [];
    if (categoryId && mongoose.Types.ObjectId.isValid(String(categoryId))) {
        clauses.push({ _id: categoryId });
    }
    const rawCat = String(category || "").trim();
    if (rawCat) {
        if (mongoose.Types.ObjectId.isValid(rawCat)) {
            clauses.push({ _id: rawCat });
        }
        clauses.push({ slug: rawCat.toLowerCase() });
        clauses.push({ name: { $regex: `^${escapeRegex(rawCat)}$`, $options: "i" } });
    }
    return clauses.length > 0 ? { $or: clauses } : null;
};

/**
 * Validates and resolves a Category and optional SubCategory reference against MongoDB.
 * Accepts category slug, name, or ObjectId, and subcategory name, slug, or ObjectId.
 */
export const resolveCategoryAndSubCategory = async ({
    category,
    categoryId,
    subCategory,
    subCategoryId,
    requireActive = true,
} = {}) => {
    const query = buildCategoryLookupQuery({ category, categoryId });
    if (!query) {
        return { error: "Category is required", statusCode: 400 };
    }

    const catDoc = await Category.findOne(query).lean();
    if (!catDoc) {
        return { error: "Selected category does not exist", statusCode: 400 };
    }

    if (requireActive && catDoc.status !== "ACTIVE") {
        return { error: `Category "${catDoc.name}" is currently inactive`, statusCode: 400 };
    }

    const rawSubId = subCategoryId ? String(subCategoryId).trim() : "";
    const rawSub = subCategory !== undefined && subCategory !== null ? String(subCategory).trim() : "";

    if (!rawSub && !rawSubId) {
        return {
            categoryDoc: catDoc,
            categorySlug: catDoc.slug,
            categoryName: catDoc.name,
            subCategoryDoc: null,
            subCategoryName: "",
        };
    }

    const subs = Array.isArray(catDoc.subCategories) ? catDoc.subCategories : [];
    const subLower = rawSub.toLowerCase();
    const subSlug = toSlug(rawSub);

    const subMatch = subs.find((s) => {
        if (rawSubId && String(s._id) === rawSubId) return true;
        if (rawSub && mongoose.Types.ObjectId.isValid(rawSub) && String(s._id) === rawSub) return true;
        if (rawSub && String(s.name || "").trim().toLowerCase() === subLower) return true;
        if (subSlug && String(s.slug || "").trim().toLowerCase() === subSlug) return true;
        return false;
    });

    if (!subMatch) {
        return {
            error: `Selected subcategory "${rawSub || rawSubId}" does not belong to category "${catDoc.name}"`,
            statusCode: 400,
        };
    }

    if (requireActive && subMatch.status === "INACTIVE") {
        return {
            error: `Subcategory "${subMatch.name}" is currently inactive`,
            statusCode: 400,
        };
    }

    return {
        categoryDoc: catDoc,
        categorySlug: catDoc.slug,
        categoryName: catDoc.name,
        subCategoryDoc: subMatch,
        subCategoryName: subMatch.name,
    };
};

/**
 * Builds a MongoDB filter clause matching ads by category (ObjectId, slug, or name)
 * and optionally resolves the Category document for subcategory lookups.
 */
export const buildCategoryFilterClause = async (categoryInput) => {
    const rawCat = String(categoryInput || "").trim();
    if (!rawCat) return { clause: null, categoryDoc: null };

    if (mongoose.connection.readyState === 1) {
        const query = buildCategoryLookupQuery({ category: rawCat });
        const catDoc = query ? await Category.findOne(query).lean() : null;
        if (catDoc) {
            return {
                categoryDoc: catDoc,
                clause: {
                    $or: [
                        { categoryId: catDoc._id },
                        { category: { $regex: `^${escapeRegex(catDoc.slug)}$`, $options: "i" } },
                        { category: { $regex: `^${escapeRegex(catDoc.name)}$`, $options: "i" } },
                    ],
                },
            };
        }
    }

    return {
        categoryDoc: null,
        clause: { category: { $regex: `^${escapeRegex(rawCat)}$`, $options: "i" } },
    };
};

/**
 * Builds a MongoDB filter clause matching ads by subcategory across subCategory and legacy fields.
 */
export const buildSubCategoryFilterClause = (subInput, categoryDoc = null) => {
    const sc = String(subInput || "").trim();
    if (!sc) return null;

    const terms = new Set([sc]);
    let subId = mongoose.Types.ObjectId.isValid(sc) ? sc : null;

    if (categoryDoc && Array.isArray(categoryDoc.subCategories)) {
        const scLower = sc.toLowerCase();
        const scSlug = toSlug(sc);
        const match = categoryDoc.subCategories.find(
            (s) =>
                (subId && String(s._id) === subId) ||
                String(s.name || "").trim().toLowerCase() === scLower ||
                (scSlug && String(s.slug || "").trim().toLowerCase() === scSlug)
        );
        if (match) {
            subId = match._id;
            if (match.name) terms.add(match.name);
            if (match.slug) terms.add(match.slug);
        }
    }

    const orClauses = [];
    if (subId) {
        orClauses.push({ subCategoryId: subId });
    }
    terms.forEach((term) => {
        const rx = { $regex: `^${escapeRegex(term)}$`, $options: "i" };
        orClauses.push(
            { subCategory: rx },
            { propertyType: rx },
            { type: rx },
            { jobType: rx },
            { petType: rx }
        );
    });

    return { $or: orClauses };
};

export const aggregateCategoryCounts = (rows, categories) => {
    const byId = new Map();
    const bySlug = new Map();
    const byName = new Map();

    categories.forEach((cat) => {
        const idStr = String(cat._id);
        byId.set(idStr, idStr);
        if (cat.slug) bySlug.set(String(cat.slug).toLowerCase(), idStr);
        if (cat.name) byName.set(String(cat.name).trim().toLowerCase(), idStr);
    });

    const totals = {};
    rows.forEach((row) => {
        const catIdRaw = row._id?.categoryId ? String(row._id.categoryId) : "";
        const catKeyRaw = String(row._id?.cat || "").trim().toLowerCase();
        const targetId =
            (catIdRaw && byId.get(catIdRaw)) ||
            bySlug.get(catKeyRaw) ||
            byName.get(catKeyRaw) ||
            null;
        if (targetId) {
            totals[targetId] = (totals[targetId] || 0) + row.count;
        }
    });
    return totals;
};
