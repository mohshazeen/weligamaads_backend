import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "weligama_ads_unit_test_secret";
process.env.CLIENT_URL = "https://weligamaads.lk";
process.env.MONGO_URI = "";

import app from "../server.js";
import Ad from "../models/Ad.js";
import Banner from "../models/Banner.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import { clearAllPublicCache } from "../utils/publicCache.js";

const startTestServer = async () => {
    const server = app.listen(0);
    const { port } = server.address();
    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

describe("Backend Performance, Bootstrap, Compression & Caching", () => {
    afterEach(() => {
        delete process.env.ENABLE_PUBLIC_CACHE;
        clearAllPublicCache();
        mock.restoreAll();
    });

    it("serves /api/bootstrap with banners, categories, locations, and ads in a single request and caches repeated reads", async () => {
        process.env.ENABLE_PUBLIC_CACHE = "true";
        let bannerQueries = 0;
        let adQueries = 0;

        mock.method(Banner, "find", () => {
            bannerQueries += 1;
            return {
                sort: () => ({
                    lean: async () => [
                        {
                            _id: "b1",
                            title: "Weligama Promo",
                            desktopImage: "https://res.cloudinary.com/demo/image/upload/v1/banner.jpg",
                            status: "ACTIVE",
                        },
                    ],
                }),
            };
        });

        mock.method(Category, "find", () => ({
            sort: () => ({
                lean: async () => [
                    {
                        _id: new mongoose.Types.ObjectId(),
                        name: "Vehicles",
                        slug: "vehicle",
                        icon: "car",
                        sortOrder: 1,
                        subCategories: [{ name: "Car", slug: "car", status: "ACTIVE", sortOrder: 1 }],
                    },
                ],
            }),
        }));

        mock.method(Ad, "aggregate", async () => []);

        mock.method(LocationArea, "find", () => ({
            sort: () => ({
                lean: async () => [{ name: "Weligama", slug: "weligama", lat: 5.975, lng: 80.4297 }],
            }),
        }));

        mock.method(Ad, "find", () => {
            adQueries += 1;
            const rows = [
                {
                    _id: "ad_fast_1",
                    title: "2022 Honda Fit",
                    category: "vehicle",
                    location: "Weligama",
                    price: 6800000,
                    status: "published",
                    createdAt: new Date().toISOString(),
                },
            ];
            return {
                select: () => ({
                    populate: () => ({
                        sort: () => ({
                            limit: () => ({
                                lean: async () => rows,
                            }),
                        }),
                    }),
                }),
            };
        });

        const srv = await startTestServer();
        try {
            const res1 = await fetch(`${srv.base}/api/bootstrap`);
            assert.equal(res1.status, 200);
            assert.match(res1.headers.get("cache-control") || "", /public,\s*max-age=30/);
            const body1 = await res1.json();
            assert.equal(body1.success, true);
            assert.equal(body1.banners.length, 1);
            assert.equal(body1.categories.length, 1);
            assert.equal(body1.locations.length, 1);
            assert.equal(body1.ads.length, 1);
            assert.equal(bannerQueries, 1);
            assert.equal(adQueries, 1);

            const res2 = await fetch(`${srv.base}/api/bootstrap`);
            assert.equal(res2.status, 200);
            const body2 = await res2.json();
            assert.equal(body2.ads[0]._id, "ad_fast_1");
            assert.equal(bannerQueries, 1);
            assert.equal(adQueries, 1);
        } finally {
            await srv.close();
        }
    });

    it("compresses large JSON payloads with br or gzip and excludes moderation internals on public ads", async () => {
        const longText = "Weligama prime coastal listing details. ".repeat(40);
        const sampleAds = Array.from({ length: 12 }, (_, idx) => ({
            _id: `ad_${idx + 1}`,
            title: `Coastal Villa ${idx + 1}`,
            category: "property",
            location: "Mirissa",
            price: 15000000 + idx * 100000,
            description: longText,
            status: "published",
            createdAt: new Date().toISOString(),
        }));

        let capturedSelect = "";
        mock.method(Ad, "find", () => ({
            select(arg) {
                capturedSelect = arg;
                return this;
            },
            populate() {
                return this;
            },
            sort() {
                return this;
            },
            limit() {
                return this;
            },
            lean: async () => sampleAds,
        }));

        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/ads`, {
                headers: { "Accept-Encoding": "gzip, br" },
            });
            assert.equal(res.status, 200);
            assert.match(res.headers.get("content-encoding") || "", /^(br|gzip)$/);
            assert.match(res.headers.get("cache-control") || "", /public,\s*max-age=15/);
            assert.match(capturedSelect, /-moderationHistory/);
            assert.match(capturedSelect, /-moderationNotes/);
            const parsed = await res.json();
            assert.equal(parsed.length, 12);
        } finally {
            await srv.close();
        }
    });
});
