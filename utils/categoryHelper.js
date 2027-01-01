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

export const VALID_CATEGORY_ICON_KEYS = [
    "car",
    "home",
    "device",
    "briefcase",
    "paw",
    "shirt",
    "sofa",
    "beauty",
    "gem",
    "palette",
    "wrench",
    "backpack",
    "globe",
    "shopping-basket",
    "services",
    "hardware",
    "box",
    "layers",
    "tag",
];

const ICON_KEY_ALIASES = {
    all: "all",
    vehicle: "car",
    vehicles: "car",
    car: "car",
    property: "home",
    properties: "home",
    home: "home",
    electronics: "device",
    electronic: "device",
    device: "device",
    jobs: "briefcase",
    job: "briefcase",
    briefcase: "briefcase",
    pets: "paw",
    pet: "paw",
    paw: "paw",
    clothes: "shirt",
    fashion: "shirt",
    shirt: "shirt",
    sofa: "sofa",
    furniture: "sofa",
    "home-appliances-furniture": "sofa",
    "home appliances & furniture": "sofa",
    sparkles: "beauty",
    sparkle: "beauty",
    beauty: "beauty",
    flower: "beauty",
    cosmetics: "beauty",
    "cosmetics-beauty": "beauty",
    "cosmetics & beauty": "beauty",
    gem: "gem",
    jewellery: "gem",
    jewelry: "gem",
    palette: "palette",
    makeup: "palette",
    wrench: "wrench",
    parts: "wrench",
    "vehicle-parts-modifications": "wrench",
    "vehicle parts & modifications": "wrench",
    backpack: "backpack",
    bag: "backpack",
    bags: "backpack",
    "school-bags-accessories": "backpack",
    "school bags & accessories": "backpack",
    globe: "globe",
    digital: "globe",
    "digital-products-online-services": "globe",
    "digital products & online services": "globe",
    "shopping-basket": "shopping-basket",
    groceries: "shopping-basket",
    food: "shopping-basket",
    "groceries-food-products": "shopping-basket",
    "groceries & food products": "shopping-basket",
    services: "services",
    service: "services",
    painter: "services",
    labour: "services",
    labor: "services",
    hardware: "hardware",
    "hardware-items": "hardware",
    "hardware items": "hardware",
    bathware: "hardware",
    tiles: "hardware",
    metal: "hardware",
    other: "box",
    others: "box",
    general: "box",
    box: "box",
    package: "box",
    layers: "layers",
    tag: "tag",
    "🚗": "car",
    "🚙": "car",
    "🏍️": "car",
    "🏍": "car",
    "🏠": "home",
    "🏡": "home",
    "🏢": "home",
    "📱": "device",
    "💻": "device",
    "📺": "device",
    "💼": "briefcase",
    "🐾": "paw",
    "🐶": "paw",
    "🐱": "paw",
    "👕": "shirt",
    "👗": "shirt",
    "👟": "shirt",
    "🛋️": "sofa",
    "🛋": "sofa",
    "🪑": "sofa",
    "🛏️": "sofa",
    "✨": "beauty",
    "💄": "beauty",
    "💅": "beauty",
    "🌸": "beauty",
    "🧴": "beauty",
    "🔧": "wrench",
    "⚙️": "wrench",
    "⚙": "wrench",
    "🎒": "backpack",
    "👜": "backpack",
    "🌐": "globe",
    "🛒": "shopping-basket",
    "🧺": "shopping-basket",
    "🍎": "shopping-basket",
    "📦": "box",
};

/**
 * Normalizes category icons to supported non-emoji React icon keys and removes legacy sparkles/emojis.
 */
export const sanitizeCategoryIcon = (icon = "", slug = "", name = "") => {
    const rawIcon = String(icon || "").trim();
    const rawLower = rawIcon.toLowerCase();
    const slugLower = String(slug || "").trim().toLowerCase();
    const nameLower = String(name || "").trim().toLowerCase();

    if (ICON_KEY_ALIASES[rawIcon]) return ICON_KEY_ALIASES[rawIcon];
    if (ICON_KEY_ALIASES[rawLower]) return ICON_KEY_ALIASES[rawLower];
    if (VALID_CATEGORY_ICON_KEYS.includes(rawLower)) return rawLower;

    if (ICON_KEY_ALIASES[slugLower]) return ICON_KEY_ALIASES[slugLower];
    if (ICON_KEY_ALIASES[nameLower]) return ICON_KEY_ALIASES[nameLower];

    const hint = `${slugLower} ${nameLower}`.trim();
    if (/beauty|cosmetic|skin|makeup|salon|spa|perfume/.test(hint)) return "beauty";
    if (/part|spare|modif|tyre|tire/.test(hint)) return "wrench";
    if (/hardware|bathware|tile|metal|steel|plumb|cement|sanitary/.test(hint)) return "hardware";
    if (/service|painter|labour|labor|mason|plumb|electric|carpenter|weld/.test(hint)) return "services";
    if (/vehicle|car|bike|auto|motor/.test(hint)) return "car";
    if (/property|house|land|villa|shop|real/.test(hint)) return "home";
    if (/electronic|phone|laptop|computer|tv|audio|appliance/.test(hint)) return "device";
    if (/furniture|sofa|bed|wardrobe|table|chair/.test(hint)) return "sofa";
    if (/job|career|work|employ/.test(hint)) return "briefcase";
    if (/pet|dog|cat|bird|fish|animal/.test(hint)) return "paw";
    if (/cloth|fashion|apparel|wear|dress/.test(hint)) return "shirt";
    if (/bag|backpack|school/.test(hint)) return "backpack";
    if (/digital|online|software|course|web/.test(hint)) return "globe";
    if (/grocer|food|fruit|vegetable|spice|dairy|drink/.test(hint)) return "shopping-basket";
    if (/other|general|misc/.test(hint)) return "box";

    return "tag";
};

export const isOtherCategory = (cat) => {
    const slug = String(cat?.slug || "").trim().toLowerCase();
    const name = String(cat?.name || "").trim().toLowerCase();
    return slug === "other" || name === "other" || slug === "others" || name === "others";
};

/**
 * Preserves category order while ensuring the catch-all "Other" category stays at the end.
 */
export const sortCategoriesWithOtherLast = (list = []) => {
    if (!Array.isArray(list)) return [];
    const regular = [];
    const others = [];
    for (const item of list) {
        if (isOtherCategory(item)) {
            others.push(item);
        } else {
            regular.push(item);
        }
    }
    return [...regular, ...others];
};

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
    isCustomSubCategory = false,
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
        const allowCustom = isCustomSubCategory === true || isCustomSubCategory === "true";
        if (allowCustom && rawSub && !rawSubId) {
            const cleanCustom = rawSub.replace(/\s+/g, " ").trim();
            if (cleanCustom.length > 80) {
                return {
                    error: "Custom subcategory name must be 80 characters or less",
                    statusCode: 400,
                };
            }
            if (mongoose.Types.ObjectId.isValid(cleanCustom)) {
                return {
                    error: "Please enter a valid custom subcategory name",
                    statusCode: 400,
                };
            }
            return {
                categoryDoc: catDoc,
                categorySlug: catDoc.slug,
                categoryName: catDoc.name,
                subCategoryDoc: null,
                subCategoryName: cleanCustom,
                isCustomSubCategory: true,
            };
        }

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
