import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import axios from "axios";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "weligama_ads_unit_test_secret";
process.env.CLIENT_URL = "https://weligamaads.lk";
process.env.MONGO_URI = "";

import app from "../server.js";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import Ad from "../models/Ad.js";
import AdRevision from "../models/AdRevision.js";
import Report from "../models/Report.js";
import Setting from "../models/Setting.js";
import Notification from "../models/Notification.js";
import ActivityLog from "../models/ActivityLog.js";
import {
    buildAdStatusSmsMessage,
    notifyAdPosterOnStatusUpdate,
} from "../utils/smsService.js";

const startTestServer = async () => {
    const server = app.listen(0);
    const { port } = server.address();
    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

const makeAdDoc = (overrides = {}) => ({
    _id: new mongoose.Types.ObjectId(),
    title: "2019 Honda Vezel Hybrid",
    category: "vehicle",
    location: "Mirissa",
    status: "pending_review",
    user: new mongoose.Types.ObjectId(),
    contactNumber: "0779998888",
    moderationNotes: [],
    moderationHistory: [],
    save: async function save() {
        return this;
    },
    ...overrides,
});

const setupAdminAndMocks = ({ usersById = {}, adsById = {}, settingsDoc = { smsUserOnModeration: true } } = {}) => {
    const adminId = new mongoose.Types.ObjectId().toString();
    const token = jwt.sign(
        { id: adminId, type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
        process.env.JWT_SECRET,
        { algorithm: "HS256" }
    );

    mock.method(Admin, "findById", () => ({
        select: async () => ({
            _id: adminId,
            name: "Weligama Moderator",
            role: "SUPER_ADMIN",
            status: "ACTIVE",
            tokenVersion: 0,
        }),
    }));

    mock.method(User, "findById", (id) => ({
        select: async () => usersById[String(id)] || null,
    }));

    mock.method(Setting, "findOne", () => ({
        lean: async () => settingsDoc,
    }));

    mock.method(Ad, "findById", async (id) => adsById[String(id)] || null);

    const createdNotifications = [];
    mock.method(Notification, "create", async (doc) => {
        createdNotifications.push(doc);
        return { _id: new mongoose.Types.ObjectId(), ...doc };
    });

    mock.method(ActivityLog, "create", async (doc) => doc);

    return { token, adminId, createdNotifications };
};

describe("Ad Status Update SMS Notifications to Ad Poster", () => {
    const prevEnv = {
        SMS_MOCK: process.env.SMS_MOCK,
        NOTIFY_API_KEY: process.env.NOTIFY_API_KEY,
        NOTIFY_USER_ID: process.env.NOTIFY_USER_ID,
        NOTIFY_SENDER_ID: process.env.NOTIFY_SENDER_ID,
    };

    afterEach(() => {
        mock.restoreAll();
        process.env.SMS_MOCK = prevEnv.SMS_MOCK;
        process.env.NOTIFY_API_KEY = prevEnv.NOTIFY_API_KEY;
        process.env.NOTIFY_USER_ID = prevEnv.NOTIFY_USER_ID;
        process.env.NOTIFY_SENDER_ID = prevEnv.NOTIFY_SENDER_ID;
    });

    it("formats clear SMS messages for all moderation statuses and generic updates", () => {
        const ad = { title: "Beachfront Villa in Weligama" };

        assert.match(
            buildAdStatusSmsMessage(ad, { status: "published", action: "published" }),
            /approved and is now live/i
        );
        assert.match(
            buildAdStatusSmsMessage(ad, { status: "approved", action: "approved" }),
            /has been approved/i
        );
        assert.match(
            buildAdStatusSmsMessage(ad, { status: "rejected", action: "rejected", reason: "Blurry photos" }),
            /was rejected.*Reason: Blurry photos/i
        );
        assert.match(
            buildAdStatusSmsMessage(ad, {
                status: "correction_requested",
                action: "correction_requested",
                reason: "Please add clearer price and land size",
            }),
            /More details needed.*Details: Please add clearer price and land size/i
        );
        assert.match(
            buildAdStatusSmsMessage(ad, { status: "suspended", action: "suspended", reason: "Policy violation" }),
            /has been suspended.*Reason: Policy violation/i
        );
        assert.match(
            buildAdStatusSmsMessage(ad, { status: "published", action: "reactivated" }),
            /has been reactivated/i
        );
        assert.match(
            buildAdStatusSmsMessage(ad, { status: "under_escalation", note: "Checking documents" }),
            /status has been updated to "under escalation".*Details: Checking documents/i
        );
    });

    it("prioritizes ad poster User.phone and falls back to ad.contactNumber when User.phone is absent", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "test_api_key";
        process.env.NOTIFY_USER_ID = "test_user_id";
        process.env.NOTIFY_SENDER_ID = "WeligamaAds";

        const dispatched = [];
        mock.method(axios, "post", async (url, payload) => {
            dispatched.push({ url, payload });
            return { data: { status: "success" } };
        });
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({ smsUserOnModeration: true }),
        }));

        const userId = new mongoose.Types.ObjectId();
        mock.method(User, "findById", () => ({
            select: async () => ({ _id: userId, phone: "0771234567", firstName: "Nimal" }),
        }));

        // 1. Uses User.phone (normalized to 94771234567) instead of ad.contactNumber
        const res1 = await notifyAdPosterOnStatusUpdate(
            { _id: "ad1", title: "Honda Fit", user: userId, contactNumber: "0710000000" },
            { status: "published", action: "published" }
        );
        assert.equal(res1.sent, true);
        assert.equal(dispatched[0].payload.to, "94771234567");

        // 2. Falls back to ad.contactNumber when ad has no user
        const res2 = await notifyAdPosterOnStatusUpdate(
            { _id: "ad2", title: "Shop Space", user: null, contactNumber: "+94 71 234 5678" },
            { status: "rejected", action: "rejected", reason: "Duplicate" }
        );
        assert.equal(res2.sent, true);
        assert.equal(dispatched[1].payload.to, "94712345678");
    });

    it("respects disabled smsUserOnModeration when initialized, but enables legacy uninitialized DB settings", async () => {
        process.env.SMS_MOCK = "true";

        // Disabled & initialized -> skips SMS
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({
                _id: "s1",
                key: "platform_settings",
                smsUserOnModeration: false,
                smsUserOnModerationInitialized: true,
            }),
        }));
        const disabledRes = await notifyAdPosterOnStatusUpdate(
            { _id: "ad1", title: "Laptop", contactNumber: "0771234567" },
            { status: "published", action: "published" }
        );
        assert.equal(disabledRes.sent, false);
        assert.equal(disabledRes.skipped, true);

        // Legacy untouched DB record (smsUserOnModeration: false without smsUserOnModerationInitialized) -> sends SMS
        mock.restoreAll();
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({
                _id: "s1",
                key: "platform_settings",
                smsUserOnModeration: false,
            }),
        }));
        const legacyRes = await notifyAdPosterOnStatusUpdate(
            { _id: "ad1", title: "Laptop", contactNumber: "0771234567" },
            { status: "published", action: "published" }
        );
        assert.equal(legacyRes.sent, true);
        assert.equal(legacyRes.to, "94771234567");
    });

    it("sends SMS to ad poster across approve, publish, reject, request-correction, suspend, and reactivate endpoints", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "live_key";
        process.env.NOTIFY_USER_ID = "live_uid";
        process.env.NOTIFY_SENDER_ID = "WeligamaAds";

        const userId = new mongoose.Types.ObjectId();
        const adId = new mongoose.Types.ObjectId();
        const adDoc = makeAdDoc({ _id: adId, user: userId, contactNumber: "0775554444" });

        const { token } = setupAdminAndMocks({
            usersById: { [String(userId)]: { _id: userId, phone: "0771112233", firstName: "Kasun" } },
            adsById: { [String(adId)]: adDoc },
        });

        const sentSms = [];
        mock.method(axios, "post", async (url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        const srv = await startTestServer();
        try {
            const headers = {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
            };

            // 1. Approve & publish immediately
            const approveRes = await fetch(`${srv.base}/api/admin/ads/${adId}/approve`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({ publishNow: true }),
            });
            assert.equal(approveRes.status, 200);
            const approveJson = await approveRes.json();
            assert.equal(approveJson.smsNotification.sent, true);

            // 2. Approve scheduled for future -> then Publish now
            const futureIso = new Date(Date.now() + 86400000).toISOString();
            const schedRes = await fetch(`${srv.base}/api/admin/ads/${adId}/approve`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({ publishNow: false, publishAt: futureIso }),
            });
            assert.equal(schedRes.status, 200);

            const pubRes = await fetch(`${srv.base}/api/admin/ads/${adId}/publish`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({}),
            });
            assert.equal(pubRes.status, 200);

            // 3. Request Correction (need details)
            const corrRes = await fetch(`${srv.base}/api/admin/ads/${adId}/request-correction`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({ reason: "Upload clear RC book photo" }),
            });
            assert.equal(corrRes.status, 200);

            // 4. Reject
            const rejRes = await fetch(`${srv.base}/api/admin/ads/${adId}/reject`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({ reason: "Prohibited item" }),
            });
            assert.equal(rejRes.status, 200);

            // 5. Suspend
            const suspRes = await fetch(`${srv.base}/api/admin/ads/${adId}/suspend`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({ reason: "Multiple spam reports" }),
            });
            assert.equal(suspRes.status, 200);

            // 6. Reactivate
            const reactRes = await fetch(`${srv.base}/api/admin/ads/${adId}/reactivate`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({}),
            });
            assert.equal(reactRes.status, 200);

            assert.equal(sentSms.length, 7);
            for (const sms of sentSms) {
                assert.equal(sms.to, "94771112233");
                assert.equal(sms.sender_id, "WeligamaAds");
            }
            assert.match(sentSms[0].message, /now live on WeligamaAds/i);
            assert.match(sentSms[1].message, /approved and scheduled/i);
            assert.match(sentSms[2].message, /now live on WeligamaAds/i);
            assert.match(sentSms[3].message, /More details needed.*Upload clear RC book photo/i);
            assert.match(sentSms[4].message, /was rejected.*Prohibited item/i);
            assert.match(sentSms[5].message, /has been suspended.*Multiple spam reports/i);
            assert.match(sentSms[6].message, /has been reactivated/i);
        } finally {
            await srv.close();
        }
    });

    it("sends SMS and creates notifications during bulk-moderate, revision moderation, and report suspension", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "live_key";
        process.env.NOTIFY_USER_ID = "live_uid";

        const user1 = new mongoose.Types.ObjectId();
        const user2 = new mongoose.Types.ObjectId();
        const ad1 = makeAdDoc({ _id: new mongoose.Types.ObjectId(), title: "Surfboard Rental", user: user1 });
        const ad2 = makeAdDoc({ _id: new mongoose.Types.ObjectId(), title: "Scooter For Sale", user: user2 });

        const { token, createdNotifications } = setupAdminAndMocks({
            usersById: {
                [String(user1)]: { _id: user1, phone: "0772223331", firstName: "Amal" },
                [String(user2)]: { _id: user2, phone: "0772223332", firstName: "Bimal" },
            },
            adsById: {
                [String(ad1._id)]: ad1,
                [String(ad2._id)]: ad2,
            },
        });

        mock.method(Ad, "find", async () => [ad1, ad2]);

        const revisionId = new mongoose.Types.ObjectId();
        mock.method(AdRevision, "findOne", async () => ({
            _id: revisionId,
            ad: ad1._id,
            status: "PENDING",
            proposedData: { title: "Updated Surfboard Rental" },
            save: async function save() { return this; },
        }));

        const reportId = new mongoose.Types.ObjectId();
        mock.method(Report, "findById", async () => ({
            _id: reportId,
            ad: ad2._id,
            reason: "Scam listing",
            status: "OPEN",
            save: async function save() { return this; },
        }));

        const sentSms = [];
        mock.method(axios, "post", async (url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        const srv = await startTestServer();
        try {
            const headers = {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
            };

            // Bulk reject
            const bulkRes = await fetch(`${srv.base}/api/admin/ads/bulk-moderate`, {
                method: "POST",
                headers,
                body: JSON.stringify({
                    ids: [String(ad1._id), String(ad2._id)],
                    action: "reject",
                    reason: "Invalid pricing",
                }),
            });
            assert.equal(bulkRes.status, 200);
            const bulkJson = await bulkRes.json();
            assert.equal(bulkJson.smsSummary.sent, 2);
            assert.equal(createdNotifications.length, 2);

            // Approve revision
            const revRes = await fetch(`${srv.base}/api/admin/ads/${ad1._id}/revisions/${revisionId}/approve`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({}),
            });
            assert.equal(revRes.status, 200);

            // Reject revision
            const revRejRes = await fetch(`${srv.base}/api/admin/ads/${ad1._id}/revisions/${revisionId}/reject`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({ reason: "Price mismatch" }),
            });
            assert.equal(revRejRes.status, 200);

            // Resolve report with suspendAd: true
            const repRes = await fetch(`${srv.base}/api/admin/reports/${reportId}/resolve`, {
                method: "PATCH",
                headers,
                body: JSON.stringify({
                    status: "RESOLVED",
                    resolutionNote: "Confirmed fraudulent ad",
                    suspendAd: true,
                }),
            });
            assert.equal(repRes.status, 200);
            const repJson = await repRes.json();
            assert.equal(repJson.smsNotification.sent, true);

            assert.equal(sentSms.length, 5);
            assert.equal(sentSms[0].to, "94772223331");
            assert.equal(sentSms[1].to, "94772223332");
            assert.match(sentSms[2].message, /edited ad/i);
            assert.equal(sentSms[2].to, "94772223331");
            assert.match(sentSms[3].message, /edit request.*not approved.*Price mismatch/i);
            assert.equal(sentSms[3].to, "94772223331");
            assert.match(sentSms[4].message, /suspended.*Confirmed fraudulent ad/i);
            assert.equal(sentSms[4].to, "94772223332");
        } finally {
            await srv.close();
        }
    });

    it("migrates legacy uninitialized settings on GET /api/admin/settings and marks initialized on PUT", async () => {
        const { token } = setupAdminAndMocks();
        const legacyDoc = {
            _id: "settings_1",
            key: "platform_settings",
            smsAdminOnNewAd: true,
            smsUserOnModeration: false,
            saveCalled: false,
            save: async function save() {
                this.saveCalled = true;
                return this;
            },
        };
        let lastUpdatePayload = null;
        mock.method(Setting, "findOneAndUpdate", async (_filter, update) => {
            if (update?.$set) {
                lastUpdatePayload = update.$set;
                return { ...legacyDoc, ...update.$set };
            }
            return legacyDoc;
        });

        const srv = await startTestServer();
        try {
            const getRes = await fetch(`${srv.base}/api/admin/settings`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            assert.equal(getRes.status, 200);
            const getJson = await getRes.json();
            assert.equal(legacyDoc.saveCalled, true);
            assert.equal(getJson.settings.smsUserOnModeration, true);
            assert.equal(getJson.settings.smsUserOnModerationInitialized, true);

            const putRes = await fetch(`${srv.base}/api/admin/settings`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ smsUserOnModeration: false }),
            });
            assert.equal(putRes.status, 200);
            assert.equal(lastUpdatePayload.smsUserOnModeration, false);
            assert.equal(lastUpdatePayload.smsUserOnModerationInitialized, true);
        } finally {
            await srv.close();
        }
    });

    it("does not block admin moderation if Notify.lk SMS gateway fails", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "live_key";
        process.env.NOTIFY_USER_ID = "live_uid";

        const userId = new mongoose.Types.ObjectId();
        const adId = new mongoose.Types.ObjectId();
        const adDoc = makeAdDoc({ _id: adId, user: userId });

        const { token } = setupAdminAndMocks({
            usersById: { [String(userId)]: { _id: userId, phone: "0771112233" } },
            adsById: { [String(adId)]: adDoc },
        });

        mock.method(axios, "post", async () => {
            throw new Error("Notify.lk network timeout");
        });

        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/admin/ads/${adId}/approve`, {
                method: "PATCH",
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ publishNow: true }),
            });
            assert.equal(res.status, 200);
            const json = await res.json();
            assert.equal(json.success, true);
            assert.equal(json.ad.status, "published");
            assert.equal(json.smsNotification.sent, false);
            assert.match(json.smsNotification.error, /timeout/i);
        } finally {
            await srv.close();
        }
    });
});
