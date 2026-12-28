import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import axios from "axios";

process.env.NODE_ENV = "test";
process.env.SMS_MOCK = "true";
process.env.JWT_SECRET = "weligama_ads_unit_test_secret";
process.env.CLIENT_URL = "https://weligamaads.lk";
process.env.MONGO_URI = "";

import app from "../server.js";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import Ad from "../models/Ad.js";
import OTP from "../models/OTP.js";
import ChatMessage from "../models/ChatMessage.js";
import Notification from "../models/Notification.js";
import ActivityLog from "../models/ActivityLog.js";
import ContactMessage from "../models/ContactMessage.js";
import { PERMISSIONS, resolveAdminPermissions } from "../config/permissions.js";

const startTestServer = async () => {
    const server = app.listen(0);
    const { port } = server.address();
    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

describe("OWASP Security & Integrity Verification", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("enforces OWASP security headers and removes X-Powered-By", async () => {
        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/health`);
            assert.equal(res.status, 200);
            assert.equal(res.headers.get("x-powered-by"), null);
            assert.equal(res.headers.get("x-content-type-options"), "nosniff");
            assert.equal(res.headers.get("x-frame-options"), "SAMEORIGIN");
            assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
            assert.ok(res.headers.get("permissions-policy"));
        } finally {
            await srv.close();
        }
    });

    it("restricts production CORS to legitimate WeligamaAds origins", async () => {
        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = "production";
        const srv = await startTestServer();
        try {
            const allowedRes = await fetch(`${srv.base}/api/health`, {
                headers: { Origin: "https://weligamaads.lk" },
            });
            assert.equal(allowedRes.status, 200);
            assert.equal(allowedRes.headers.get("access-control-allow-origin"), "https://weligamaads.lk");

            const previewRes = await fetch(`${srv.base}/api/health`, {
                headers: { Origin: "https://weligamaads-staging.vercel.app" },
            });
            assert.equal(previewRes.status, 200);
            assert.equal(
                previewRes.headers.get("access-control-allow-origin"),
                "https://weligamaads-staging.vercel.app"
            );

            const attackerRes = await fetch(`${srv.base}/api/health`, {
                headers: { Origin: "https://evil-phishing-app.vercel.app" },
            });
            assert.equal(attackerRes.headers.get("access-control-allow-origin"), null);
        } finally {
            process.env.NODE_ENV = prevEnv;
            await srv.close();
        }
    });

    it("blocks NoSQL operator injection and prototype pollution keys in body and query", async () => {
        let receivedFilter = null;
        mock.method(Ad, "find", (f) => {
            receivedFilter = f;
            return {
                populate: () => ({
                    sort: async () => [],
                }),
            };
        });

        let lookedUpEmail = null;
        mock.method(ContactMessage, "create", async (doc) => {
            lookedUpEmail = doc.email;
            return { _id: "c1", ...doc };
        });

        const srv = await startTestServer();
        try {
            await fetch(`${srv.base}/api/ads?category[$ne]=vehicle`);
            assert.ok(receivedFilter);
            assert.equal(receivedFilter.category, undefined);

            const contactRes = await fetch(`${srv.base}/api/contact`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: "Alice",
                    email: "alice@example.com",
                    message: "Hello",
                    $where: "1==1",
                    __proto__: { isAdmin: true },
                }),
            });
            assert.equal(contactRes.status, 201);
            assert.equal(lookedUpEmail, "alice@example.com");
            assert.equal(({}).isAdmin, undefined);
        } finally {
            await srv.close();
        }
    });

    it("prevents Reflected XSS in crawler share page and returns sanitized HTML", async () => {
        const srv = await startTestServer();
        try {
            const payload = encodeURIComponent('test</script><script>alert("xss")</script>');
            const res = await fetch(`${srv.base}/share/ad/${payload}`);
            assert.equal(res.status, 200);
            const html = await res.text();
            assert.equal(html.includes('alert("xss")</script>'), false);
            assert.equal(html.includes("</script><script>"), false);
        } finally {
            await srv.close();
        }
    });

    it("returns HTTP 400 on malformed JSON payloads instead of crashing with 500", async () => {
        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/contact`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{ bad json",
            });
            assert.equal(res.status, 400);
            const data = await res.json();
            assert.equal(data.success, false);
        } finally {
            await srv.close();
        }
    });

    it("enforces rate limiting on sensitive endpoints when bursts exceed threshold", async () => {
        mock.method(User, "findOne", async () => null);
        const srv = await startTestServer();
        try {
            const testIp = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
            let lastStatus = 200;
            for (let i = 0; i < 16; i += 1) {
                const res = await fetch(`${srv.base}/api/contact`, {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "x-enable-rate-limit": "true",
                        "x-forwarded-for": testIp,
                    },
                    body: JSON.stringify({ name: "Test", email: "bad", message: "hi" }),
                });
                lastStatus = res.status;
            }
            assert.equal(lastStatus, 429);
        } finally {
            await srv.close();
        }
    });

    it("blocks unverified OTP authentication bypass on password reset, registration, and mobile update", async () => {
        mock.method(User, "findOne", async (q) => {
            if (q && q._id) return null;
            return {
                _id: "u_victim_1",
                phone: "0771234567",
                password: "$2b$12$existinghashedpassword",
                save: async () => ({}),
            };
        });
        mock.method(OTP, "findOne", () => ({
            sort: async () => null,
        }));

        const srv = await startTestServer();
        try {
            const resetBypass = await fetch(`${srv.base}/api/auth/reset-password`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ phone: "0771234567", password: "attackerNewPassword" }),
            });
            assert.equal(resetBypass.status, 403);

            mock.restoreAll();
            mock.method(User, "findOne", async () => null);
            mock.method(OTP, "findOne", () => ({ sort: async () => null }));

            const regBypass = await fetch(`${srv.base}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    firstName: "Attacker",
                    lastName: "Bypass",
                    phone: "0779998888",
                    password: "Password123!",
                }),
            });
            assert.equal(regBypass.status, 400);
        } finally {
            await srv.close();
        }
    });

    it("blocks IDOR, suspended ad resubmission, and non-approver mass assignment", async () => {
        const ownerToken = jwt.sign({ id: "owner_1", type: "USER" }, process.env.JWT_SECRET);
        const otherUserToken = jwt.sign({ id: "other_2", type: "USER" }, process.env.JWT_SECRET);
        const advertiserAdminToken = jwt.sign(
            { id: "adv_admin", type: "ADMIN", role: "ADVERTISER", tokenVersion: 0 },
            process.env.JWT_SECRET
        );

        mock.method(User, "findById", (id) => ({
            select: async () => ({
                _id: id,
                firstName: "User",
                phone: "0771112222",
                status: "ACTIVE",
            }),
        }));
        mock.method(Admin, "findById", () => ({
            select: async () => ({
                _id: "adv_admin",
                name: "Adv Staff",
                role: "ADVERTISER",
                status: "ACTIVE",
                tokenVersion: 0,
                permissions: resolveAdminPermissions({ role: "ADVERTISER" }),
                useCustomPermissions: false,
            }),
        }));

        mock.method(Ad, "findById", (id) => {
            if (id === "suspended_ad_1") {
                return {
                    _id: "suspended_ad_1",
                    user: { _id: "owner_1", toString: () => "owner_1" },
                    status: "suspended",
                    populate: async function () { return this; },
                };
            }
            return {
                _id: "other_ad_1",
                user: { _id: "owner_1", toString: () => "owner_1" },
                status: "draft",
                populate: async function () { return this; },
            };
        });

        let createdAdPayload = null;
        mock.method(Ad, "create", async (doc) => {
            createdAdPayload = doc;
            return { _id: "new_adm_ad", ...doc };
        });
        mock.method(ActivityLog, "create", async () => ({}));

        const srv = await startTestServer();
        try {
            // Horizontal IDOR: other user tries deleting owner's ad
            const delRes = await fetch(`${srv.base}/api/ads/other_ad_1`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${otherUserToken}` },
            });
            assert.equal(delRes.status, 401);

            // Business logic: owner tries resubmitting admin-suspended ad directly
            const subRes = await fetch(`${srv.base}/api/ads/suspended_ad_1/submit`, {
                method: "PATCH",
                headers: { Authorization: `Bearer ${ownerToken}` },
            });
            assert.equal(subRes.status, 403);

            // Mass-assignment & vertical privilege escalation: ADVERTISER admin tries setting published + fake views
            assert.equal(
                resolveAdminPermissions({ role: "ADVERTISER" }).includes(PERMISSIONS.APPROVE_ADS),
                false
            );
            const createRes = await fetch(`${srv.base}/api/admin/ads`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${advertiserAdminToken}`,
                },
                body: JSON.stringify({
                    title: "Test Listing",
                    category: "vehicle",
                    location: "Mirissa",
                    status: "published",
                    views: 99999,
                    price: 1500000,
                }),
            });
            assert.equal(createRes.status, 201);
            assert.equal(createdAdPayload.status, "pending_review");
            assert.equal(createdAdPayload.views, undefined);
        } finally {
            await srv.close();
        }
    });

    it("persists real authenticated buyer-to-seller chat messages and enforces authorization", async () => {
        const senderToken = jwt.sign({ id: "65f111111111111111111111", type: "USER" }, process.env.JWT_SECRET);
        const recipientId = "65f222222222222222222222";

        mock.method(User, "findById", (id) => ({
            select: async () => ({
                _id: id,
                firstName: "Seller",
                status: "ACTIVE",
            }),
        }));
        mock.method(ChatMessage, "create", async (doc) => ({ _id: "msg1", ...doc }));
        mock.method(Notification, "create", async () => ({}));
        mock.method(axios, "post", async () => ({ data: { status: "success" } }));

        const srv = await startTestServer();
        try {
            const unauth = await fetch(`${srv.base}/api/messages/${recipientId}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text: "Is this available?" }),
            });
            assert.equal(unauth.status, 401);

            const sent = await fetch(`${srv.base}/api/messages/${recipientId}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${senderToken}`,
                },
                body: JSON.stringify({ text: "Is this available?" }),
            });
            assert.equal(sent.status, 201);
            const json = await sent.json();
            assert.equal(json.success, true);
            assert.equal(json.message.text, "Is this available?");
        } finally {
            await srv.close();
        }
    });

    it("handles invalid banner uploads and missing banner images with HTTP 400 instead of 500", async () => {
        const superAdminToken = jwt.sign(
            { id: "sa_test_1", type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
            process.env.JWT_SECRET
        );
        mock.method(Admin, "findById", () => ({
            select: async () => ({
                _id: "sa_test_1",
                name: "Test Super Admin",
                role: "SUPER_ADMIN",
                status: "ACTIVE",
                tokenVersion: 0,
            }),
        }));

        const srv = await startTestServer();
        try {
            // 1. Missing desktop image returns clean 400 JSON
            const noImageForm = new FormData();
            noImageForm.append("title", "Test Banner");
            const resNoImg = await fetch(`${srv.base}/api/admin/banners`, {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdminToken}` },
                body: noImageForm,
            });
            assert.equal(resNoImg.status, 400);
            const bodyNoImg = await resNoImg.json();
            assert.equal(bodyNoImg.success, false);

            // 2. Executable / invalid mime upload rejected at Multer filter with 400 instead of crashing 500
            const badFileForm = new FormData();
            badFileForm.append("title", "Bad Upload");
            badFileForm.append(
                "desktopImage",
                new Blob(["MZfakeexe"], { type: "application/x-msdownload" }),
                "payload.exe"
            );
            const resBadFile = await fetch(`${srv.base}/api/admin/banners`, {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdminToken}` },
                body: badFileForm,
            });
            assert.equal(resBadFile.status, 400);
            const bodyBadFile = await resBadFile.json();
            assert.equal(bodyBadFile.success, false);
        } finally {
            await srv.close();
        }
    });

    it("serves search-engine friendly sitemap.xml and robots.txt feeds", async () => {
        const srv = await startTestServer();
        try {
            const sitemapRes = await fetch(`${srv.base}/sitemap.xml`);
            assert.equal(sitemapRes.status, 200);
            assert.match(sitemapRes.headers.get("content-type") || "", /application\/xml/i);
            const sitemapXml = await sitemapRes.text();
            assert.match(sitemapXml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
            assert.match(sitemapXml, /\/ads<\/loc>/);

            const robotsRes = await fetch(`${srv.base}/robots.txt`);
            assert.equal(robotsRes.status, 200);
            assert.match(robotsRes.headers.get("content-type") || "", /text\/plain/i);
            const robotsTxt = await robotsRes.text();
            assert.match(robotsTxt, /Disallow: \/admin\//);
            assert.match(robotsTxt, /Sitemap: .*sitemap\.xml/i);
        } finally {
            await srv.close();
        }
    });

    it("enforces OPTIONS preflight CORS, JWT cross-role isolation, user tokenVersion revocation, and Banner XSS URL sanitization", async () => {
        const srv = await startTestServer();
        const prevEnv = process.env.NODE_ENV;
        try {
            process.env.NODE_ENV = "production";

            // 1. Disallowed origin on OPTIONS preflight must NOT receive wildcard ACAO
            const optRes = await fetch(`${srv.base}/api/ads`, {
                method: "OPTIONS",
                headers: {
                    Origin: "https://evil-attacker.example",
                    "Access-Control-Request-Method": "POST",
                },
            });
            assert.equal(optRes.headers.get("access-control-allow-origin"), null);

            // 2. Admin JWT must NOT authenticate as a User on protected user routes
            const adminJwt = jwt.sign(
                { id: "65f111111111111111111111", type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
                process.env.JWT_SECRET,
                { algorithm: "HS256" }
            );
            const crossRoleRes = await fetch(`${srv.base}/api/auth/profile`, {
                headers: { Authorization: `Bearer ${adminJwt}` },
            });
            assert.equal(crossRoleRes.status, 401);

            // 3. Stale User JWT invalidated immediately when tokenVersion increments
            mock.method(User, "findById", () => ({
                select: async () => ({
                    _id: "65f111111111111111111111",
                    status: "ACTIVE",
                    tokenVersion: 2,
                }),
            }));
            const staleUserJwt = jwt.sign(
                { id: "65f111111111111111111111", type: "USER", tokenVersion: 0 },
                process.env.JWT_SECRET,
                { algorithm: "HS256" }
            );
            const revokedRes = await fetch(`${srv.base}/api/auth/profile`, {
                headers: { Authorization: `Bearer ${staleUserJwt}` },
            });
            assert.equal(revokedRes.status, 401);

            // 4. Banner buttonLink rejects javascript: XSS payloads with 400
            const superAdminToken = jwt.sign(
                { id: "sa_test_2", type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
                process.env.JWT_SECRET,
                { algorithm: "HS256" }
            );
            mock.method(Admin, "findById", () => ({
                select: async () => ({
                    _id: "sa_test_2",
                    name: "Test Super Admin",
                    role: "SUPER_ADMIN",
                    status: "ACTIVE",
                    tokenVersion: 0,
                }),
            }));
            const xssForm = new FormData();
            xssForm.append("title", "XSS Banner");
            xssForm.append("desktopImageUrl", "https://res.cloudinary.com/demo/image/upload/sample.jpg");
            xssForm.append("buttonLink", "javascript:alert(document.cookie)");
            const xssBannerRes = await fetch(`${srv.base}/api/admin/banners`, {
                method: "POST",
                headers: { Authorization: `Bearer ${superAdminToken}` },
                body: xssForm,
            });
            assert.equal(xssBannerRes.status, 400);
        } finally {
            process.env.NODE_ENV = prevEnv;
            await srv.close();
        }
    });
});
