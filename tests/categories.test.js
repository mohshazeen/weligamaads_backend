import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
process.env.SMS_MOCK = "true";
process.env.JWT_SECRET = "weligama_ads_unit_test_secret";
process.env.CLIENT_URL = "https://weligamaads.lk";
process.env.MONGO_URI = "";

import app from "../server.js";
import Admin from "../models/Admin.js";
import Ad from "../models/Ad.js";
import Category from "../models/Category.js";
import ActivityLog from "../models/ActivityLog.js";
import {
    DEFAULT_CATEGORIES,
    EXISTING_DEFAULT_CATEGORIES,
    EXPANDED_CATEGORIES,
} from "../config/defaultCategories.js";
import { ensureSeededCategories } from "../utils/seedDefaults.js";
import {
    resolveCategoryAndSubCategory,
    buildCategoryFilterClause,
    buildSubCategoryFilterClause,
    sanitizeCategoryIcon,
    sortCategoriesWithOtherLast,
} from "../utils/categoryHelper.js";
import { getPublicCategories } from "../controllers/categoryController.js";
import { getCategoryAnalytics } from "../controllers/analyticsController.js";
import { resolveAdminPermissions } from "../config/permissions.js";

const startTestServer = async () => {
    const server = app.listen(0);
    const { port } = server.address();
    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

const createMockRes = () => ({
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(payload) {
        this.body = payload;
        return this;
    },
    setHeader(name, value) {
        this.headers[String(name).toLowerCase()] = value;
        return this;
    },
});

describe("Expanded Categories & Subcategories System", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("defines all 7 existing and 8 new main categories with all 102 required subcategories", () => {
        assert.equal(EXISTING_DEFAULT_CATEGORIES.length, 7);
        assert.equal(EXPANDED_CATEGORIES.length, 8);
        assert.equal(DEFAULT_CATEGORIES.length, 15);

        const expectedCounts = {
            "home-appliances-furniture": 16,
            "cosmetics-beauty": 12,
            "vehicle-parts-modifications": 15,
            "school-bags-accessories": 9,
            "digital-products-online-services": 13,
            "groceries-food-products": 13,
            services: 13,
            "hardware-items": 11,
        };

        let totalNewSubs = 0;
        for (const [slug, expectedLen] of Object.entries(expectedCounts)) {
            const cat = EXPANDED_CATEGORIES.find((c) => c.slug === slug);
            assert.ok(cat, `Missing category ${slug}`);
            assert.equal(cat.subCategories.length, expectedLen, `Unexpected subcategory count for ${slug}`);
            totalNewSubs += cat.subCategories.length;
        }
        assert.equal(totalNewSubs, 102);
    });

    it("seeds new categories idempotently while preserving existing categories without duplication", async () => {
        const stored = EXISTING_DEFAULT_CATEGORIES.map((c, idx) => ({
            _id: `existing_${idx + 1}`,
            ...c,
            status: "ACTIVE",
            subCategories: c.subCategories.map((s, sIdx) => ({
                _id: `sub_${idx}_${sIdx}`,
                status: "ACTIVE",
                ...s,
            })),
        }));

        mock.method(Category, "findOne", async (query) => {
            const clauses = query?.$or || [];
            return (
                stored.find((doc) =>
                    clauses.some((clause) => {
                        if (clause.slug && doc.slug === clause.slug) return true;
                        if (clause.name?.$regex) {
                            const rx = new RegExp(clause.name.$regex, clause.name.$options || "");
                            return rx.test(doc.name);
                        }
                        return false;
                    })
                ) || null
            );
        });

        mock.method(Category, "create", async (doc) => {
            const created = { _id: `new_${stored.length + 1}`, status: "ACTIVE", ...doc };
            stored.push(created);
            return created;
        });

        const firstRun = await ensureSeededCategories({ syncExpandedSubCategories: false });
        assert.equal(firstRun.preserved.length, 7);
        assert.equal(firstRun.created.length, 8);
        assert.equal(stored.length, 15);

        // Second run must create 0 new categories and preserve all 15
        const secondRun = await ensureSeededCategories({ syncExpandedSubCategories: false });
        assert.equal(secondRun.created.length, 0);
        assert.equal(secondRun.preserved.length, 15);
        assert.equal(stored.length, 15);
    });

    it("validates category-subcategory relationships and rejects mismatched or inactive references", async () => {
        const homeCat = {
            _id: new mongoose.Types.ObjectId(),
            name: "Home Appliances & Furniture",
            slug: "home-appliances-furniture",
            status: "ACTIVE",
            subCategories: [
                { _id: new mongoose.Types.ObjectId(), name: "Sofas & Sofa Sets", slug: "sofas-sofa-sets", status: "ACTIVE" },
                { _id: new mongoose.Types.ObjectId(), name: "Fans", slug: "fans", status: "INACTIVE" },
            ],
        };

        mock.method(Category, "findOne", () => ({
            lean: async () => homeCat,
        }));

        const ok = await resolveCategoryAndSubCategory({
            category: "home-appliances-furniture",
            subCategory: "Sofas & Sofa Sets",
            requireActive: true,
        });
        assert.equal(ok.error, undefined);
        assert.equal(ok.categorySlug, "home-appliances-furniture");
        assert.equal(ok.subCategoryName, "Sofas & Sofa Sets");
        assert.equal(String(ok.categoryDoc._id), String(homeCat._id));

        const mismatch = await resolveCategoryAndSubCategory({
            category: "home-appliances-furniture",
            subCategory: "Skincare",
            requireActive: true,
        });
        assert.match(mismatch.error, /does not belong to category/i);

        const inactiveSub = await resolveCategoryAndSubCategory({
            category: "home-appliances-furniture",
            subCategory: "Fans",
            requireActive: true,
        });
        assert.match(inactiveSub.error, /currently inactive/i);

        const customOk = await resolveCategoryAndSubCategory({
            category: "home-appliances-furniture",
            subCategory: "  Gaming   Desk  ",
            isCustomSubCategory: true,
            requireActive: true,
        });
        assert.equal(customOk.error, undefined);
        assert.equal(customOk.subCategoryName, "Gaming Desk");
        assert.equal(customOk.subCategoryDoc, null);
        assert.equal(customOk.isCustomSubCategory, true);

        const customTooLong = await resolveCategoryAndSubCategory({
            category: "home-appliances-furniture",
            subCategory: "A".repeat(81),
            isCustomSubCategory: true,
            requireActive: true,
        });
        assert.match(customTooLong.error, /80 characters or less/i);

        const customInactiveMatch = await resolveCategoryAndSubCategory({
            category: "home-appliances-furniture",
            subCategory: "Fans",
            isCustomSubCategory: true,
            requireActive: true,
        });
        assert.match(customInactiveMatch.error, /currently inactive/i);

        const subFilter = buildSubCategoryFilterClause("sofas-sofa-sets", homeCat);
        assert.ok(subFilter.$or.some((c) => c.subCategoryId));
        assert.ok(subFilter.$or.some((c) => c.subCategory?.$regex?.includes("Sofas")));
    });

    it("enforces category management permissions and blocks deleting categories with existing ads", async () => {
        const modToken = jwt.sign(
            { id: "mod_cat_test", type: "ADMIN", role: "MODERATOR", tokenVersion: 0 },
            process.env.JWT_SECRET
        );
        const managerToken = jwt.sign(
            { id: "mgr_cat_test", type: "ADMIN", role: "AD_MANAGER", tokenVersion: 0 },
            process.env.JWT_SECRET
        );

        mock.method(Admin, "findById", (id) => ({
            select: async () => ({
                _id: id,
                name: id === "mod_cat_test" ? "Moderator" : "Ad Manager",
                role: id === "mod_cat_test" ? "MODERATOR" : "AD_MANAGER",
                status: "ACTIVE",
                tokenVersion: 0,
                permissions: resolveAdminPermissions({
                    role: id === "mod_cat_test" ? "MODERATOR" : "AD_MANAGER",
                }),
                useCustomPermissions: false,
            }),
        }));

        const catIdWithAds = new mongoose.Types.ObjectId();
        const catIdEmpty = new mongoose.Types.ObjectId();

        mock.method(Category, "findById", async (id) => {
            if (String(id) === String(catIdWithAds)) {
                return { _id: catIdWithAds, name: "Cosmetics & Beauty", slug: "cosmetics-beauty" };
            }
            if (String(id) === String(catIdEmpty)) {
                return { _id: catIdEmpty, name: "Temp Test Category", slug: "temp-test-category" };
            }
            return null;
        });

        mock.method(Ad, "countDocuments", async (filter) => {
            const hasWithAds = filter?.$or?.some((c) => String(c.categoryId) === String(catIdWithAds));
            return hasWithAds ? 3 : 0;
        });
        mock.method(Category, "deleteOne", async () => ({ deletedCount: 1 }));
        mock.method(ActivityLog, "create", async () => ({}));

        const srv = await startTestServer();
        try {
            // Moderator lacks MANAGE_CATEGORIES -> 403
            const modAdminListRes = await fetch(`${srv.base}/api/categories/admin/all`, {
                headers: { Authorization: `Bearer ${modToken}` },
            });
            assert.equal(modAdminListRes.status, 403);

            const modDeleteRes = await fetch(`${srv.base}/api/categories/${catIdEmpty}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${modToken}` },
            });
            assert.equal(modDeleteRes.status, 403);

            // Manager has MANAGE_CATEGORIES, but deleting category with ads is blocked -> 409
            const blockedDeleteRes = await fetch(`${srv.base}/api/categories/${catIdWithAds}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${managerToken}` },
            });
            assert.equal(blockedDeleteRes.status, 409);
            const blockedJson = await blockedDeleteRes.json();
            assert.match(blockedJson.message, /3 advertisement\(s\)/);

            // Manager deleting empty category succeeds -> 200
            const okDeleteRes = await fetch(`${srv.base}/api/categories/${catIdEmpty}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${managerToken}` },
            });
            assert.equal(okDeleteRes.status, 200);
            const okJson = await okDeleteRes.json();
            assert.equal(okJson.deleted, true);
        } finally {
            await srv.close();
        }
    });

    it("merges all categories with actual Ad aggregation counts in admin category analytics", async () => {
        const catAId = new mongoose.Types.ObjectId();
        const catBId = new mongoose.Types.ObjectId();

        mock.method(Category, "find", () => ({
            sort: () => ({
                lean: async () => [
                    { _id: catAId, name: "Groceries & Food Products", slug: "groceries-food-products", status: "ACTIVE", sortOrder: 13, subCategories: [{ name: "Spices" }, { name: "Fruits" }] },
                    { _id: catBId, name: "School Bags & Accessories", slug: "school-bags-accessories", status: "ACTIVE", sortOrder: 11, subCategories: [{ name: "School Bags" }] },
                ],
            }),
        }));

        mock.method(Ad, "aggregate", async () => [
            {
                _id: { cat: "groceries-food-products", categoryId: catAId },
                total: 4,
                live: 3,
                pending: 1,
                rejected: 0,
                views: 42,
            },
        ]);

        const res = createMockRes();
        await getCategoryAnalytics({}, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.equal(res.body.categories.length, 2);

        const groceries = res.body.categories.find((c) => c.category === "groceries-food-products");
        const bags = res.body.categories.find((c) => c.category === "school-bags-accessories");
        assert.equal(groceries.categoryName, "Groceries & Food Products");
        assert.equal(groceries.total, 4);
        assert.equal(groceries.live, 3);
        assert.equal(groceries.pending, 1);
        assert.equal(groceries.views, 42);
        assert.equal(groceries.subCategoryCount, 2);
        assert.equal(bags.total, 0);
        assert.equal(bags.subCategoryCount, 1);
    });

    it("builds fallback category filter clauses safely when disconnected", async () => {
        const { clause } = await buildCategoryFilterClause("vehicle-parts-modifications");
        assert.ok(clause.category.$regex);
        assert.match("vehicle-parts-modifications", new RegExp(clause.category.$regex, "i"));
    });

    it("places Other at the end and avoids sparkles or emoji category icons", () => {
        const lastCategory = DEFAULT_CATEGORIES[DEFAULT_CATEGORIES.length - 1];
        assert.equal(lastCategory.slug, "other");
        assert.equal(lastCategory.sortOrder, 15);

        for (const cat of DEFAULT_CATEGORIES) {
            assert.notEqual(cat.icon, "sparkles");
            assert.match(cat.icon, /^[a-z0-9-]+$/);
            if (cat.slug !== "other") {
                assert.ok(cat.sortOrder < lastCategory.sortOrder);
            }
        }

        assert.equal(sanitizeCategoryIcon("sparkles", "cosmetics-beauty"), "beauty");
        assert.equal(sanitizeCategoryIcon("✨", "cosmetics-beauty"), "beauty");
        assert.equal(sanitizeCategoryIcon("🚗", "vehicle"), "car");
        assert.equal(sanitizeCategoryIcon("🔥", "custom-sale", "Custom Sale"), "tag");

        const reordered = sortCategoriesWithOtherLast([
            { slug: "vehicle", name: "Vehicles" },
            { slug: "other", name: "Other" },
            { slug: "groceries-food-products", name: "Groceries & Food Products" },
        ]);
        assert.deepEqual(
            reordered.map((c) => c.slug),
            ["vehicle", "groceries-food-products", "other"]
        );
    });

    it("upgrades legacy emoji/sparkles icons and old Other sortOrder in ensureSeededCategories and getPublicCategories", async () => {
        const saved = [];
        const legacyDocs = DEFAULT_CATEGORIES.map((c) => {
            const doc = {
                _id: new mongoose.Types.ObjectId(),
                ...c,
                status: "ACTIVE",
                icon: c.slug === "vehicle" ? "🚗" : c.slug === "cosmetics-beauty" ? "sparkles" : c.icon,
                sortOrder: c.slug === "other" ? 7 : c.sortOrder,
                async save() {
                    saved.push({ slug: this.slug, icon: this.icon, sortOrder: this.sortOrder });
                },
            };
            return doc;
        });

        mock.method(Category, "findOne", async (query) => {
            const clauses = query?.$or || [];
            return (
                legacyDocs.find((doc) =>
                    clauses.some((clause) => clause.slug && doc.slug === clause.slug)
                ) || null
            );
        });

        await ensureSeededCategories({ syncExpandedSubCategories: false });
        assert.equal(saved.find((s) => s.slug === "vehicle")?.icon, "car");
        assert.equal(saved.find((s) => s.slug === "cosmetics-beauty")?.icon, "beauty");
        assert.equal(saved.find((s) => s.slug === "other")?.sortOrder, 15);

        mock.method(Category, "find", () => ({
            sort: () => ({
                lean: async () => [
                    { _id: new mongoose.Types.ObjectId(), name: "Vehicles", slug: "vehicle", icon: "🚗", sortOrder: 1, subCategories: [] },
                    { _id: new mongoose.Types.ObjectId(), name: "Other", slug: "other", icon: "📦", sortOrder: 7, subCategories: [] },
                    { _id: new mongoose.Types.ObjectId(), name: "Cosmetics & Beauty", slug: "cosmetics-beauty", icon: "sparkles", sortOrder: 8, subCategories: [] },
                ],
            }),
        }));
        mock.method(Ad, "aggregate", async () => []);

        const res = createMockRes();
        await getPublicCategories({}, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(
            res.body.categories.map((c) => c.slug),
            ["vehicle", "cosmetics-beauty", "other"]
        );
        assert.deepEqual(
            res.body.categories.map((c) => c.icon),
            ["car", "beauty", "box"]
        );
    });
});
