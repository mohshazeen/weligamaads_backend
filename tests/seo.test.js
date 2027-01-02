import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import Ad from "../models/Ad.js";
import Category from "../models/Category.js";
import {
    buildCanonicalAdPath,
    extractAdObjectId,
    normalizeCanonicalOrigin,
    slugifySeoSegment,
} from "../utils/seoSlug.js";
import {
    renderAdSharePage,
    renderRobotsTxt,
    renderSitemapXml,
} from "../controllers/shareController.js";

const makeExpressRes = () => {
    const res = {
        statusCode: 200,
        headers: {},
        body: "",
        setHeader(k, v) {
            this.headers[k] = v;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        send(payload) {
            this.body = payload;
            return this;
        },
    };
    return res;
};

describe("SEO Architecture, Canonical Slugs, Sitemap & Structured Data", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("normalizes canonical origin to https://www.weligamaads.lk", () => {
        assert.equal(normalizeCanonicalOrigin(""), "https://www.weligamaads.lk");
        assert.equal(normalizeCanonicalOrigin("https://weligamaads.lk/"), "https://www.weligamaads.lk");
        assert.equal(normalizeCanonicalOrigin("http://weligamaads.lk"), "https://www.weligamaads.lk");
        assert.equal(normalizeCanonicalOrigin("https://www.weligamaads.lk/"), "https://www.weligamaads.lk");
    });

    it("builds descriptive ad slug paths and extracts 24-hex ObjectIds safely", () => {
        const sampleAd = {
            _id: "69dfc530f19b208fd4a0fbb3",
            title: "Used Samsung Galaxy S23 256GB",
            location: "Weligama",
        };
        const path = buildCanonicalAdPath(sampleAd);
        assert.equal(path, "/ad/used-samsung-galaxy-s23-256gb-weligama-69dfc530f19b208fd4a0fbb3");
        assert.equal(extractAdObjectId(path.replace("/ad/", "")), "69dfc530f19b208fd4a0fbb3");
        assert.equal(extractAdObjectId("69dfc530f19b208fd4a0fbb3"), "69dfc530f19b208fd4a0fbb3");

        const propAd = {
            _id: "69dfc4eaf19b208fd4a0fbb2",
            propertyType: "House",
            purpose: "sale",
            location: "Mirissa",
        };
        assert.equal(buildCanonicalAdPath(propAd), "/ad/house-for-sale-mirissa-69dfc4eaf19b208fd4a0fbb2");
        assert.equal(slugifySeoSegment("TV & Audio"), "tv-and-audio");
    });

    it("renders Product, JobPosting, Service JSON-LD & canonicals cleanly without exposing private contact fields", async () => {
        mock.method(Ad, "findById", () => ({
            lean: async () => ({
                _id: "69dfc530f19b208fd4a0fbb3",
                title: "Used HP Core i5 Laptop",
                category: "electronics",
                subCategory: "Computers & Laptops",
                location: "Weligama",
                price: 95000,
                status: "published",
                description: "Clean i5 laptop in great working condition.",
                contactNumber: "0779998888",
                images: ["https://res.cloudinary.com/demo/image/upload/sample.jpg"],
            }),
        }));

        const res = makeExpressRes();
        await renderAdSharePage({ params: { id: "used-hp-core-i5-laptop-69dfc530f19b208fd4a0fbb3" } }, res);
        assert.equal(res.statusCode, 200);
        assert.match(res.body, /<link rel="canonical" href="https:\/\/www\.weligamaads\.lk\/ad\/used-hp-core-i5-laptop-weligama-69dfc530f19b208fd4a0fbb3" \/>/);
        assert.equal(res.body.includes("0779998888"), false);

        const schemas = [...res.body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
            (m) => JSON.parse(m[1])
        );
        assert.equal(schemas.some((s) => s["@type"] === "BreadcrumbList"), true);
        const productSchema = schemas.find((s) => s["@type"] === "Product");
        assert.ok(productSchema);
        assert.equal(productSchema.offers.priceCurrency, "LKR");
        assert.equal(productSchema.offers.price, 95000);

        mock.restoreAll();
        mock.method(Ad, "findById", () => ({
            lean: async () => ({
                _id: "69dfc530f19b208fd4a0fbb4",
                title: "Waiter Wanted",
                category: "jobs",
                subCategory: "Full-time",
                location: "Mirissa",
                salary: 65000,
                status: "approved",
                companyName: "Mirissa Beach Cafe",
                description: "Full time experienced waiter required.",
            }),
        }));

        const jobRes = makeExpressRes();
        await renderAdSharePage({ params: { id: "69dfc530f19b208fd4a0fbb4" } }, jobRes);
        const jobSchemas = [...jobRes.body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
            (m) => JSON.parse(m[1])
        );
        const jobSchema = jobSchemas.find((s) => s["@type"] === "JobPosting");
        assert.ok(jobSchema);
        assert.equal(jobSchema.hiringOrganization.name, "Mirissa Beach Cafe");
        assert.equal(jobSchema.baseSalary.value.value, 65000);
    });

    it("marks unavailable or non-public ads as noindex, nofollow on share crawler pages", async () => {
        mock.method(Ad, "findById", () => ({
            lean: async () => ({
                _id: "69dfc530f19b208fd4a0fbb5",
                title: "Pending Item",
                status: "pending_review",
            }),
        }));

        const res = makeExpressRes();
        await renderAdSharePage({ params: { id: "69dfc530f19b208fd4a0fbb5" } }, res);
        assert.match(res.body, /content="noindex, nofollow"/i);
    });

    it("emits deduplicated www canonical URLs for populated routes in sitemap.xml & robots.txt", async () => {
        const prevReadyState = mongoose.connection.readyState;
        Object.defineProperty(mongoose.connection, "readyState", {
            value: 1,
            configurable: true,
            writable: true,
        });
        try {
            mock.method(Category, "find", () => ({
                select: () => ({
                    lean: async () => [
                        { slug: "vehicle", updatedAt: new Date("2027-01-01T00:00:00Z") },
                        { slug: "electronics", updatedAt: new Date("2027-01-01T00:00:00Z") },
                    ],
                }),
            }));
            mock.method(Ad, "find", () => ({
                select: () => ({
                    sort: () => ({
                        limit: () => ({
                            lean: async () => [
                                {
                                    _id: "69dfc530f19b208fd4a0fbb3",
                                    title: "Iphone X",
                                    category: "electronics",
                                    subCategory: "Mobile Phones",
                                    location: "Kokmaduwa",
                                    updatedAt: new Date("2027-01-01T00:00:00Z"),
                                },
                            ],
                        }),
                    }),
                }),
            }));

            const res = makeExpressRes();
            await renderSitemapXml({}, res);
            assert.equal(res.statusCode, 200);
            const locs = [...res.body.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
            assert.equal(new Set(locs).size, locs.length);
            assert.ok(locs.includes("https://www.weligamaads.lk/ads/weligama/electronics"));
            assert.ok(locs.includes("https://www.weligamaads.lk/ads/weligama/electronics/mobile-phones"));
            assert.ok(locs.includes("https://www.weligamaads.lk/ads/location/kokmaduwa"));
            assert.ok(locs.includes("https://www.weligamaads.lk/ad/iphone-x-kokmaduwa-69dfc530f19b208fd4a0fbb3"));
            assert.equal(locs.some((u) => u.includes("/admin") || u.includes("/login") || u.endsWith("/post-ad")), false);

            const robotsRes = makeExpressRes();
            renderRobotsTxt({}, robotsRes);
            assert.match(robotsRes.body, /Sitemap: https:\/\/www\.weligamaads\.lk\/sitemap\.xml/);
            assert.match(robotsRes.body, /Disallow: \/saved/);
            assert.match(robotsRes.body, /Disallow: \/post-ad/);
        } finally {
            delete mongoose.connection.readyState;
            if (mongoose.connection.readyState !== prevReadyState) {
                Object.defineProperty(mongoose.connection, "readyState", {
                    value: prevReadyState,
                    configurable: true,
                    writable: true,
                });
            }
        }
    });
});
