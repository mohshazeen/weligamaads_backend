import { describe, it, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import axios from "axios";

process.env.NODE_ENV = "test";
process.env.SMS_MOCK = "true";
process.env.JWT_SECRET = "weligama_ads_unit_test_secret";
process.env.CLIENT_URL = "https://weligamaads.lk";
process.env.MONGO_URI = "";

import {
    PERMISSIONS,
    ALL_PERMISSIONS,
    resolveAdminPermissions,
    hasPermission,
} from "../config/permissions.js";
import {
    SRI_LANKA_CENTER,
    WELIGAMA_CENTER,
    EXISTING_WELIGAMA_AREAS,
    findAreaCoordinate,
} from "../config/weligamaAreas.js";
import {
    adminProtect,
    requirePermission,
    requireAnyPermission,
} from "../middleware/adminMiddleware.js";
import {
    normalizeMobile,
    getAllActiveAdminPhones,
    notifyAllActiveAdminsAdForReview,
} from "../utils/smsService.js";
import {
    PUBLIC_AD_STATUSES,
    createAd,
    getAds,
    getAdViews,
    incrementAdView,
    submitAdForReview,
} from "../controllers/adController.js";
import {
    login as adminLogin,
    verifyLoginOTP,
    approveAd,
    rejectAd,
    requestCorrection,
    suspendAd,
    reactivateAd,
    bulkModerateAds,
} from "../controllers/adminController.js";
import { renderAdSharePage } from "../controllers/shareController.js";
import Admin from "../models/Admin.js";
import Banner from "../models/Banner.js";
import Ad from "../models/Ad.js";
import OTP from "../models/OTP.js";
import Notification from "../models/Notification.js";
import ActivityLog from "../models/ActivityLog.js";
import Setting from "../models/Setting.js";
import app from "../server.js";

const createMockRes = () => {
    const res = {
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
        send(payload) {
            this.body = payload;
            return this;
        },
        setHeader(name, value) {
            this.headers[String(name).toLowerCase()] = value;
            return this;
        },
    };
    return res;
};

describe("Role-Based Permissions & Authorization Middleware", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("grants all permissions to SUPER_ADMIN and scoped defaults to MODERATOR, AD_MANAGER, ADVERTISER", () => {
        const superPerms = resolveAdminPermissions({ role: "SUPER_ADMIN" });
        assert.deepEqual(superPerms.sort(), [...ALL_PERMISSIONS].sort());

        const mod = { role: "MODERATOR" };
        assert.equal(hasPermission(mod, PERMISSIONS.APPROVE_ADS), true);
        assert.equal(hasPermission(mod, PERMISSIONS.RESOLVE_REPORTS), true);
        assert.equal(hasPermission(mod, PERMISSIONS.MANAGE_BANNERS), false);
        assert.equal(hasPermission(mod, PERMISSIONS.MANAGE_ADMINS), false);
        assert.equal(hasPermission(mod, PERMISSIONS.DELETE_ADS), false);

        const manager = { role: "AD_MANAGER" };
        assert.equal(hasPermission(manager, PERMISSIONS.MANAGE_BANNERS), true);
        assert.equal(hasPermission(manager, PERMISSIONS.MANAGE_CATEGORIES), true);
        assert.equal(hasPermission(manager, PERMISSIONS.MANAGE_ATTRIBUTES), true);
        assert.equal(hasPermission(manager, PERMISSIONS.MANAGE_USERS), false);

        const advertiser = { role: "ADVERTISER" };
        assert.equal(hasPermission(advertiser, PERMISSIONS.CREATE_ADS), true);
        assert.equal(hasPermission(advertiser, PERMISSIONS.APPROVE_ADS), false);
    });

    it("supports custom permission overrides on Admin accounts", () => {
        const customMod = {
            role: "MODERATOR",
            useCustomPermissions: true,
            permissions: [PERMISSIONS.VIEW_ADS, PERMISSIONS.MANAGE_BANNERS],
        };
        assert.equal(hasPermission(customMod, PERMISSIONS.MANAGE_BANNERS), true);
        assert.equal(hasPermission(customMod, PERMISSIONS.APPROVE_ADS), false);
    });

    it("enforces requirePermission and requireAnyPermission with HTTP 403 when missing", () => {
        const guard = requirePermission(PERMISSIONS.MANAGE_ADMINS);
        const modReq = {
            admin: { _id: "m1", role: "MODERATOR" },
            adminPermissions: resolveAdminPermissions({ role: "MODERATOR" }),
        };
        const modRes = createMockRes();
        let nextCalled = false;
        guard(modReq, modRes, () => {
            nextCalled = true;
        });
        assert.equal(nextCalled, false);
        assert.equal(modRes.statusCode, 403);
        assert.deepEqual(modRes.body.missingPermissions, [PERMISSIONS.MANAGE_ADMINS]);

        const anyGuard = requireAnyPermission(PERMISSIONS.VIEW_REPORTS, PERMISSIONS.MANAGE_SETTINGS);
        const anyRes = createMockRes();
        let anyNext = false;
        anyGuard(modReq, anyRes, () => {
            anyNext = true;
        });
        assert.equal(anyNext, true);
    });

    it("validates admin JWT, tokenVersion, and ACTIVE status in adminProtect", async () => {
        const token = jwt.sign(
            { id: "admin123", type: "ADMIN", role: "MODERATOR", tokenVersion: 2 },
            process.env.JWT_SECRET
        );

        mock.method(Admin, "findById", () => ({
            select: async () => ({
                _id: "admin123",
                name: "Mod One",
                role: "MODERATOR",
                status: "ACTIVE",
                tokenVersion: 2,
                permissions: [],
                useCustomPermissions: false,
            }),
        }));

        const req = { headers: { authorization: `Bearer ${token}` } };
        const res = createMockRes();
        let passed = false;
        await adminProtect(req, res, () => {
            passed = true;
        });
        assert.equal(passed, true);
        assert.equal(req.admin.name, "Mod One");
        assert.ok(req.adminPermissions.includes(PERMISSIONS.APPROVE_ADS));

        // Expired tokenVersion returns 401
        const staleToken = jwt.sign(
            { id: "admin123", type: "ADMIN", role: "MODERATOR", tokenVersion: 1 },
            process.env.JWT_SECRET
        );
        const staleRes = createMockRes();
        await adminProtect({ headers: { authorization: `Bearer ${staleToken}` } }, staleRes, () => {});
        assert.equal(staleRes.statusCode, 401);
        assert.equal(staleRes.body.sessionInvalidated, true);
    });
});

describe("Notify.lk SMS Alert to ALL Active Admins", () => {
    const origEnv = { ...process.env };

    beforeEach(() => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "unit_test_api_key";
        process.env.NOTIFY_USER_ID = "unit_test_user";
        process.env.NOTIFY_SENDER_ID = "WeligamaAds";
    });

    afterEach(() => {
        mock.restoreAll();
        process.env = { ...origEnv };
    });

    it("normalizes Sri Lankan phone numbers properly", () => {
        assert.equal(normalizeMobile("0771234567"), "94771234567");
        assert.equal(normalizeMobile("+94 77 123 4567"), "94771234567");
        assert.equal(normalizeMobile("712345678"), "94712345678");
        assert.throws(() => normalizeMobile("12345"));
    });

    it("queries only ACTIVE admins, deduplicates phones, and sends SMS to ALL active admins on review", async () => {
        let queriedFilter = null;
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({ key: "platform_settings", smsAdminOnNewAd: true }),
        }));
        mock.method(Admin, "find", (filter) => {
            queriedFilter = filter;
            return {
                select: async () => [
                    { name: "Super", phone: "0771111111", status: "ACTIVE" },
                    { name: "Mod One", mobile: "+94712222222", status: "ACTIVE" },
                    { name: "Manager", phone: "0763333333", status: "ACTIVE" },
                    { name: "Duplicate", phone: "94771111111", status: "ACTIVE" },
                    { name: "Invalid", phone: "bad", status: "ACTIVE" },
                ],
            };
        });

        const sentPayloads = [];
        mock.method(axios, "post", async (url, payload) => {
            sentPayloads.push({ url, payload });
            return { data: { status: "success" } };
        });

        const phones = await getAllActiveAdminPhones();
        assert.deepEqual(queriedFilter, { status: "ACTIVE" });
        assert.equal(phones.length, 3);

        const result = await notifyAllActiveAdminsAdForReview({
            title: "Beachfront Villa in Mirissa",
            category: "property",
            location: "Mirissa",
        });

        assert.equal(result.sent, 3);
        assert.equal(result.failed, 0);
        assert.equal(sentPayloads.length, 3);
        assert.deepEqual(
            sentPayloads.map((p) => p.payload.to),
            ["94771111111", "94712222222", "94763333333"]
        );
        assert.match(sentPayloads[0].payload.message, /WeligamaAds Alert/);
        assert.match(sentPayloads[0].payload.message, /Beachfront Villa in Mirissa/);
        assert.match(sentPayloads[0].payload.message, /received for review/i);
    });

    it("continues dispatching remaining admin SMS alerts even if one fails", async () => {
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({ key: "platform_settings", smsAdminOnNewAd: true }),
        }));
        mock.method(Admin, "find", () => ({
            select: async () => [
                { name: "Admin 1", phone: "0771111111" },
                { name: "Admin 2", phone: "0772222222" },
            ],
        }));

        let calls = 0;
        mock.method(axios, "post", async () => {
            calls += 1;
            if (calls === 1) throw new Error("Simulated SMS timeout");
            return { data: { status: "success" } };
        });

        const result = await notifyAllActiveAdminsAdForReview(
            { title: "Used Honda Dio", category: "vehicle", location: "Palena" },
            { isResubmission: true }
        );
        assert.equal(result.sent, 1);
        assert.equal(result.failed, 1);
        assert.equal(result.total, 2);
    });
});

describe("Advertisement Submission, Backward-Compatible Listing & Moderation", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("creates pending_review ad and triggers SMS to all active admins", async () => {
        let createdDoc = null;
        const smsTargets = [];

        mock.method(Ad, "create", async (data) => {
            createdDoc = { _id: "ad_001", ...data };
            return createdDoc;
        });
        mock.method(ActivityLog, "create", async () => ({}));
        mock.method(Notification, "create", async () => ({}));
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({ key: "platform_settings", smsAdminOnNewAd: true }),
        }));
        mock.method(Admin, "find", () => ({
            select: async () => [
                { name: "A1", phone: "0770000001" },
                { name: "A2", phone: "0770000002" },
            ],
        }));

        // SMS_MOCK=true in test mode
        const origLog = console.log;
        mock.method(console, "log", (...args) => {
            const line = args.join(" ");
            if (line.includes("[SMS MOCK]")) smsTargets.push(line);
        });

        const req = {
            user: { _id: "u1", id: "u1", firstName: "Kamal", lastName: "Perera", phone: "0779999999", status: "ACTIVE" },
            body: {
                title: "Surfboard Rental Midigama",
                category: "other",
                location: "Midigama",
                price: "3500",
                description: "Fresh epoxy boards available daily.",
                customAttributes: JSON.stringify({ operating_hours: "6AM - 7PM" }),
            },
            files: [],
        };
        const res = createMockRes();
        await createAd(req, res);
        console.log = origLog;

        assert.equal(res.statusCode, 201);
        assert.equal(createdDoc.status, "pending_review");
        assert.equal(createdDoc.customAttributes.operating_hours, "6AM - 7PM");
        assert.equal(smsTargets.length, 2);
        assert.match(smsTargets[0], /94770000001/);
        assert.match(smsTargets[1], /94770000002/);
    });

    it("saves draft without sending admin SMS, then sends SMS when submitAdForReview is called", async () => {
        const draftAd = {
            _id: "ad_draft_1",
            title: "Tuk Tuk Hire",
            category: "vehicle",
            location: "Weligama",
            user: { toString: () => "u1" },
            status: "draft",
            moderationHistory: [],
            save: async function () {
                return this;
            },
        };

        mock.method(Ad, "findById", async () => draftAd);
        mock.method(Notification, "create", async () => ({}));
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({ smsAdminOnNewAd: true }),
        }));
        mock.method(Admin, "find", () => ({
            select: async () => [{ name: "Admin", phone: "0778888888" }],
        }));

        const smsLogs = [];
        mock.method(console, "log", (...args) => {
            const line = args.join(" ");
            if (line.includes("[SMS MOCK]")) smsLogs.push(line);
        });

        const res = createMockRes();
        await submitAdForReview(
            { params: { id: "ad_draft_1" }, user: { id: "u1", _id: "u1", phone: "0771112222" } },
            res
        );

        assert.equal(res.statusCode, 200);
        assert.equal(draftAd.status, "pending_review");
        assert.equal(smsLogs.length, 1);
        assert.match(smsLogs[0], /94778888888/);
    });

    it("keeps getAds backward-compatible plain array response and supports paginated response", async () => {
        assert.deepEqual(PUBLIC_AD_STATUSES, ["approved", "published", "edit_pending"]);

        const sampleAds = [{ _id: "1", title: "Room in Pelena", status: "approved" }];
        mock.method(Ad, "find", () => ({
            populate: () => ({
                sort: () => Object.assign(Promise.resolve(sampleAds), {
                    skip: () => ({
                        limit: async () => sampleAds,
                    }),
                }),
            }),
        }));
        mock.method(Ad, "countDocuments", async () => 1);

        const plainRes = createMockRes();
        await getAds({ query: {} }, plainRes);
        assert.equal(Array.isArray(plainRes.body), true);
        assert.equal(plainRes.body.length, 1);

        const pagedRes = createMockRes();
        await getAds({ query: { paginated: "true", page: "1", limit: "10" } }, pagedRes);
        assert.equal(pagedRes.body.success, true);
        assert.equal(pagedRes.body.total, 1);
        assert.equal(pagedRes.body.ads.length, 1);
    });

    it("executes approve, reject (reason required), correction request, suspend, reactivate, and bulk permission check", async () => {
        const mockAd = {
            _id: "ad_mod_1",
            title: "Sea View Villa",
            user: "u1",
            status: "pending_review",
            moderationHistory: [],
            moderationNotes: [],
            save: async function () {
                return this;
            },
        };
        mock.method(Ad, "findById", async () => mockAd);
        mock.method(Notification, "create", async () => ({}));
        mock.method(ActivityLog, "create", async () => ({}));

        const adminReq = { params: { id: "ad_mod_1" }, admin: { _id: "adm1", name: "Super", role: "SUPER_ADMIN" }, body: {} };

        // Approve now -> published
        const approveRes = createMockRes();
        await approveAd({ ...adminReq, body: { publishNow: true } }, approveRes);
        assert.equal(mockAd.status, "published");
        assert.equal(approveRes.body.success, true);

        // Reject without reason -> 400
        const badRejectRes = createMockRes();
        await rejectAd({ ...adminReq, body: { reason: "" } }, badRejectRes);
        assert.equal(badRejectRes.statusCode, 400);

        // Reject with reason -> rejected
        const rejectRes = createMockRes();
        await rejectAd({ ...adminReq, body: { reason: "Blurry photos" } }, rejectRes);
        assert.equal(mockAd.status, "rejected");
        assert.equal(mockAd.rejectionReason, "Blurry photos");

        // Request correction -> correction_requested
        const corrRes = createMockRes();
        await requestCorrection({ ...adminReq, body: { reason: "Add clear frontage image" } }, corrRes);
        assert.equal(mockAd.status, "correction_requested");
        assert.equal(mockAd.correctionNote, "Add clear frontage image");

        // Suspend -> Reactivate
        const suspRes = createMockRes();
        await suspendAd({ ...adminReq, body: { reason: "Spam report" } }, suspRes);
        assert.equal(mockAd.status, "suspended");

        const reactRes = createMockRes();
        await reactivateAd({ ...adminReq, body: {} }, reactRes);
        assert.equal(mockAd.status, "published");

        // Bulk delete denied for MODERATOR
        const bulkDenyRes = createMockRes();
        await bulkModerateAds(
            {
                admin: { _id: "mod1", name: "Mod", role: "MODERATOR" },
                body: { ids: ["ad_mod_1"], action: "delete" },
            },
            bulkDenyRes
        );
        assert.equal(bulkDenyRes.statusCode, 403);
    });
});

describe("Sri Lanka Map Coordinates & WhatsApp Open Graph Sharing", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("resolves all 26 existing Weligama areas plus aliases and verified Sri Lanka/Weligama centers", () => {
        assert.equal(SRI_LANKA_CENTER.zoom, 7);
        assert.equal(WELIGAMA_CENTER.zoom, 13);
        assert.equal(EXISTING_WELIGAMA_AREAS.length, 26);

        for (const area of EXISTING_WELIGAMA_AREAS) {
            const found = findAreaCoordinate(area.name);
            assert.ok(found, `Expected coordinate for ${area.name}`);
            assert.ok(found.lat > 5 && found.lat < 10);
            assert.ok(found.lng > 79 && found.lng < 82);
        }

        assert.equal(findAreaCoordinate("Pelena")?.name, "Palena");
        assert.equal(findAreaCoordinate("Kumbalgama")?.name, "Kubalgama");
        const customOverride = findAreaCoordinate("Mirissa", [
            { name: "Mirissa", lat: 5.9501, lng: 80.4602, district: "Matara" },
        ]);
        assert.equal(customOverride.lat, 5.9501);
    });

    it("renders crawler-accessible Open Graph HTML for shared advertisements", async () => {
        mock.method(Ad, "findById", () => ({
            lean: async () => ({
                _id: "share123",
                title: "Toyota Aqua 2016 Hybrid",
                price: 6850000,
                category: "vehicle",
                location: "Denipitiya",
                description: "First owner well maintained car in Denipitiya.",
                status: "published",
                images: ["https://res.cloudinary.com/demo/image/upload/v1/car.png"],
            }),
        }));

        const res = createMockRes();
        await renderAdSharePage({ params: { id: "share123" } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
        assert.match(res.body, /<meta property="og:title" content="Toyota Aqua 2016 Hybrid - Rs\. 6,850,000 \| WeligamaAds" \/>/);
        assert.match(res.body, /<meta property="og:url" content="https:\/\/weligamaads\.lk\/ad\/share123" \/>/);
        assert.match(res.body, /<meta name="twitter:card" content="summary_large_image" \/>/);
        assert.match(res.body, /w_800,h_600,c_fill,g_auto,q_80,f_jpg\/v1\/car\.jpg/);
    });

    it("wires Express HTTP routes cleanly (/api/health, /share/ad/:id, protected /api/admin/ads)", async () => {
        mock.method(Ad, "findById", () => ({ lean: async () => null }));

        const server = app.listen(0);
        const { port } = server.address();
        const base = `http://127.0.0.1:${port}`;

        try {
            const healthRes = await fetch(`${base}/api/health`);
            assert.equal(healthRes.status, 200);
            const healthJson = await healthRes.json();
            assert.equal(healthJson.status, "OK");

            const shareRes = await fetch(`${base}/share/ad/nonexistent`);
            assert.equal(shareRes.status, 200);
            const shareHtml = await shareRes.text();
            assert.match(shareHtml, /og:title/);

            const adminRes = await fetch(`${base}/api/admin/ads`);
            assert.equal(adminRes.status, 401);
        } finally {
            await new Promise((resolve) => server.close(resolve));
        }
    });

    it("validates Mongoose 9 Admin and Banner schemas without callback next errors and supports mobile-only admin login", async () => {
        const mobileAdmin = new Admin({
            name: "Mobile Super Admin",
            phone: "0771234567",
            password: "hashed_pw_placeholder",
            role: "SUPER_ADMIN",
        });
        await mobileAdmin.validate();
        assert.equal(mobileAdmin.mobile, "0771234567");
        assert.equal(mobileAdmin.email, undefined);

        const banner = new Banner({
            title: "Promo",
            image: "https://example.com/banner.jpg",
        });
        await banner.validate();
        assert.equal(banner.desktopImage, "https://example.com/banner.jpg");

        let queriedOr = null;
        let sentOtpMessage = "";
        let storedOtpHash = "";
        const mockAdminDoc = {
            _id: "adm_mob_1",
            name: "Mobile Admin",
            phone: "0771234567",
            mobile: "0771234567",
            role: "SUPER_ADMIN",
            status: "ACTIVE",
            permissions: [...ALL_PERMISSIONS],
            tokenVersion: 0,
            requireOtp: true,
            matchPassword: async (pw) => pw === "secret123",
            save: async function () { return this; },
        };

        mock.method(Admin, "findOne", (q) => {
            queriedOr = q;
            return { select: async () => mockAdminDoc };
        });
        mock.method(Admin, "findById", async () => mockAdminDoc);
        mock.method(OTP, "findOne", (q) => {
            if (!q.createdAt && q.verified === false) {
                return {
                    sort: async () => ({
                        _id: "otp_rec_1",
                        otpHash: storedOtpHash,
                        attempts: 0,
                        expiresAt: new Date(Date.now() + 60000),
                        save: async () => ({}),
                    }),
                };
            }
            return null;
        });
        mock.method(OTP, "deleteMany", async () => ({}));
        mock.method(OTP, "deleteOne", async () => ({}));
        mock.method(OTP, "create", async (doc) => {
            storedOtpHash = doc.otpHash;
            return doc;
        });
        mock.method(axios, "post", async (url, payload) => {
            if (payload?.message) sentOtpMessage = payload.message;
            return { data: { status: "success" } };
        });
        mock.method(console, "log", (...args) => {
            const line = args.join(" ");
            if (line.includes("[SMS MOCK]")) sentOtpMessage = line;
        });
        mock.method(ActivityLog, "create", async () => ({}));

        const prevEnv = { ...process.env };
        process.env.MONGO_URI = "";
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "unit_test_key";
        process.env.NOTIFY_USER_ID = "unit_test_user";
        try {
            const loginRes = createMockRes();
            await adminLogin({ body: { identifier: "+94771234567", password: "secret123" } }, loginRes);
            assert.equal(loginRes.statusCode, 200);
            assert.equal(loginRes.body.success, true);
            assert.equal(loginRes.body.requiresOTP, true);
            assert.equal(loginRes.body.token, undefined);
            assert.ok(queriedOr.$or.some((c) => c.phone === "0771234567"));

            const otpMatch = sentOtpMessage.match(/(\d{6})/);
            assert.ok(otpMatch, "Expected 6-digit OTP in dispatched SMS");

            const verifyRes = createMockRes();
            await verifyLoginOTP({ body: { adminId: "adm_mob_1", otp: otpMatch[1] } }, verifyRes);
            assert.equal(verifyRes.statusCode, 200);
            assert.equal(verifyRes.body.success, true);
            assert.ok(verifyRes.body.token);
        } finally {
            process.env = prevEnv;
        }
    });

    it("tracks and serves live ad views atomically even if prior views field was null", async () => {
        let currentViews = null;
        mock.method(Ad, "findOneAndUpdate", () => ({
            lean: async () => {
                currentViews = Number(currentViews || 0) + 1;
                return { _id: "ad_view_1", status: "published", views: currentViews };
            },
        }));
        mock.method(Ad, "findById", () => ({
            select: () => ({
                lean: async () => ({ _id: "ad_view_1", status: "published", views: currentViews }),
            }),
        }));

        const viewRes1 = createMockRes();
        await incrementAdView({ params: { id: "ad_view_1" } }, viewRes1);
        assert.equal(viewRes1.statusCode, 200);
        assert.equal(viewRes1.body.views, 1);

        const viewRes2 = createMockRes();
        await incrementAdView({ params: { id: "ad_view_1" } }, viewRes2);
        assert.equal(viewRes2.statusCode, 200);
        assert.equal(viewRes2.body.views, 2);

        const liveRes = createMockRes();
        await getAdViews({ params: { id: "ad_view_1" } }, liveRes);
        assert.equal(liveRes.statusCode, 200);
        assert.equal(liveRes.body.views, 2);
        assert.equal(liveRes.headers["cache-control"], "no-store");
    });
});
