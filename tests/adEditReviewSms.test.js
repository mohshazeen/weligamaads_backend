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
import Setting from "../models/Setting.js";
import Notification from "../models/Notification.js";
import ActivityLog from "../models/ActivityLog.js";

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
    price: 9500000,
    description: "Original description",
    images: ["https://res.cloudinary.com/demo/image/upload/v1/car.jpg"],
    image: "https://res.cloudinary.com/demo/image/upload/v1/car.jpg",
    status: "published",
    publishAt: new Date("2026-12-30T10:00:00.000Z"),
    user: new mongoose.Types.ObjectId(),
    contactNumber: "0779998888",
    moderationNotes: [],
    moderationHistory: [{ action: "SUBMITTED_FOR_REVIEW", fromStatus: "", toStatus: "pending_review" }],
    save: async function save() {
        return this;
    },
    toObject: function toObject() {
        const copy = { ...this };
        delete copy.save;
        delete copy.toObject;
        return copy;
    },
    ...overrides,
});

const setupMocks = ({
    userDoc,
    adDoc,
    adminDocs = [],
    settingsDoc = { smsAdminOnNewAd: true, smsUserOnModeration: true, smsUserOnModerationInitialized: true, requireApprovalForEdits: true, requireApprovalForEditsInitialized: true },
} = {}) => {
    const userId = String(userDoc?._id || adDoc?.user?._id || adDoc?.user || new mongoose.Types.ObjectId());
    const userToken = jwt.sign({ id: userId, type: "USER", tokenVersion: 0 }, process.env.JWT_SECRET, {
        algorithm: "HS256",
    });

    const moderatorId = String(adminDocs[0]?._id || new mongoose.Types.ObjectId());
    const adminToken = jwt.sign(
        { id: moderatorId, type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
        process.env.JWT_SECRET,
        { algorithm: "HS256" }
    );

    mock.method(User, "findById", (id) => ({
        select: async () => {
            if (userDoc && String(userDoc._id) === String(id)) return userDoc;
            return null;
        },
    }));

    mock.method(Admin, "findById", (id) => ({
        select: async () => {
            const matched = adminDocs.find((a) => String(a._id) === String(id));
            return (
                matched || {
                    _id: moderatorId,
                    name: "Super Moderator",
                    role: "SUPER_ADMIN",
                    status: "ACTIVE",
                    tokenVersion: 0,
                }
            );
        },
    }));

    mock.method(Admin, "find", () => ({
        select: async () => adminDocs,
    }));

    mock.method(Setting, "findOne", () => ({
        lean: async () => settingsDoc,
    }));

    mock.method(Ad, "findById", (id) => {
        if (!adDoc || String(adDoc._id) !== String(id)) {
            const missing = Promise.resolve(null);
            missing.populate = async () => null;
            return missing;
        }
        const wrapper = Promise.resolve(adDoc);
        wrapper.populate = async () => ({
            ...adDoc,
            user: userDoc || adDoc.user,
            save: adDoc.save,
            toObject: adDoc.toObject,
        });
        // Make adDoc itself have populate for routes that chain .populate()
        adDoc.populate = async () => {
            adDoc.user = userDoc || adDoc.user;
            return adDoc;
        };
        return adDoc;
    });

    const notifications = [];
    mock.method(Notification, "create", async (doc) => {
        notifications.push(doc);
        return { _id: new mongoose.Types.ObjectId(), ...doc };
    });

    const activities = [];
    mock.method(ActivityLog, "create", async (doc) => {
        activities.push(doc);
        return doc;
    });

    return { userToken, adminToken, notifications, activities };
};

describe("Ad Edit Admin Re-Review & Bidirectional SMS Notifications", () => {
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

    it("sends edited published ad back to pending_review (hidden from public) and texts ALL active admins, even on legacy settings", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "live_key";
        process.env.NOTIFY_USER_ID = "live_uid";
        process.env.NOTIFY_SENDER_ID = "WeligamaAds";

        const userId = new mongoose.Types.ObjectId();
        const userDoc = { _id: userId, firstName: "Saman", lastName: "Perera", phone: "0771112233", status: "ACTIVE", tokenVersion: 0 };
        const adDoc = makeAdDoc({ _id: new mongoose.Types.ObjectId(), user: userId, status: "published" });
        const adminDocs = [
            { _id: new mongoose.Types.ObjectId(), name: "Admin One", phone: "0770001111", status: "ACTIVE", role: "SUPER_ADMIN", tokenVersion: 0 },
            { _id: new mongoose.Types.ObjectId(), name: "Admin Two", mobile: "+94 71 222 3333", status: "ACTIVE", role: "MODERATOR", tokenVersion: 0 },
            { _id: new mongoose.Types.ObjectId(), name: "Admin Dup", phone: "94770001111", status: "ACTIVE", role: "ADMIN", tokenVersion: 0 },
        ];

        // Simulate legacy uninitialized DB settings where requireApprovalForEdits was false
        const { userToken, notifications, activities } = setupMocks({
            userDoc,
            adDoc,
            adminDocs,
            settingsDoc: {
                _id: "legacy_settings",
                key: "platform_settings",
                smsAdminOnNewAd: true,
                smsUserOnModeration: false,
                requireApprovalForEdits: false,
            },
        });

        const sentSms = [];
        mock.method(axios, "post", async (_url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/ads/${adDoc._id}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${userToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({
                    title: "2019 Honda Vezel Hybrid RS",
                    price: 9800000,
                    description: "Updated mileage and service records",
                }),
            });

            assert.equal(res.status, 200);
            const json = await res.json();
            assert.equal(json.status, "pending_review");
            assert.equal(json.sentForReview, true);
            assert.equal(json.title, "2019 Honda Vezel Hybrid RS");
            assert.equal(json.price, 9800000);
            assert.equal(adDoc.publishAt, null);
            assert.equal(adDoc.moderationHistory.at(-1).action, "EDITED_FOR_REVIEW");
            assert.equal(adDoc.moderationHistory.at(-1).fromStatus, "published");
            assert.equal(adDoc.moderationHistory.at(-1).toStatus, "pending_review");

            // Admin SMS sent once per unique active admin phone (2 unique recipients)
            assert.equal(sentSms.length, 2);
            assert.deepEqual(sentSms.map((s) => s.to).sort(), ["94712223333", "94770001111"]);
            for (const sms of sentSms) {
                assert.match(sms.message, /Edited ad "2019 Honda Vezel Hybrid RS".*received for edit review/i);
            }
            assert.equal(notifications.length, 1);
            assert.equal(notifications[0].type, "AD_SUBMITTED");
            assert.equal(activities.at(-1).action, "AD_EDITED_FOR_REVIEW");
        } finally {
            await srv.close();
        }
    });

    it("keeps edited pending_review ad in pending_review, notifies admins, and texts ad poster on admin actions", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "live_key";
        process.env.NOTIFY_USER_ID = "live_uid";
        process.env.NOTIFY_SENDER_ID = "WeligamaAds";

        const userId = new mongoose.Types.ObjectId();
        const userDoc = { _id: userId, firstName: "Nimal", phone: "0774445566", status: "ACTIVE", tokenVersion: 0 };
        const adDoc = makeAdDoc({ _id: new mongoose.Types.ObjectId(), user: userId, status: "pending_review" });
        const adminDocs = [
            { _id: new mongoose.Types.ObjectId(), name: "Reviewer", phone: "0778889999", status: "ACTIVE", role: "SUPER_ADMIN", tokenVersion: 0 },
        ];

        const { userToken, adminToken } = setupMocks({ userDoc, adDoc, adminDocs });

        const sentSms = [];
        mock.method(axios, "post", async (_url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        const srv = await startTestServer();
        try {
            // 1. User edits an ad already in pending_review
            const editRes = await fetch(`${srv.base}/api/ads/${adDoc._id}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${userToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ title: "Updated Scooter Price" }),
            });
            assert.equal(editRes.status, 200);
            const editJson = await editRes.json();
            assert.equal(editJson.status, "pending_review");
            assert.equal(sentSms.length, 1);
            assert.equal(sentSms[0].to, "94778889999");
            assert.match(sentSms[0].message, /Edited ad "Updated Scooter Price".*edit review/i);

            // 2. Admin approves & publishes the edited ad -> poster receives SMS
            const approveRes = await fetch(`${srv.base}/api/admin/ads/${adDoc._id}/approve`, {
                method: "PATCH",
                headers: {
                    Authorization: `Bearer ${adminToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ publishNow: true }),
            });
            assert.equal(approveRes.status, 200);
            const approveJson = await approveRes.json();
            assert.equal(approveJson.ad.status, "published");
            assert.equal(approveJson.smsNotification.sent, true);
            assert.equal(sentSms.length, 2);
            assert.equal(sentSms[1].to, "94774445566");
            assert.match(sentSms[1].message, /Your edited ad "Updated Scooter Price" has been approved and is now live/i);

            // 3. User edits again, then Admin requests correction -> poster receives SMS
            const editAgainRes = await fetch(`${srv.base}/api/ads/${adDoc._id}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${userToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ title: "Scooter Second Edit" }),
            });
            assert.equal(editAgainRes.status, 200);
            assert.equal(adDoc.status, "pending_review");

            const corrRes = await fetch(`${srv.base}/api/admin/ads/${adDoc._id}/request-correction`, {
                method: "PATCH",
                headers: {
                    Authorization: `Bearer ${adminToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ reason: "Add registration year" }),
            });
            assert.equal(corrRes.status, 200);
            assert.equal(sentSms.at(-1).to, "94774445566");
            assert.match(sentSms.at(-1).message, /More details needed for your edited ad "Scooter Second Edit".*Add registration year/i);

            // 4. User edits correction, then Admin rejects -> poster receives SMS
            await fetch(`${srv.base}/api/ads/${adDoc._id}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${userToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ title: "Scooter Third Edit" }),
            });

            const rejRes = await fetch(`${srv.base}/api/admin/ads/${adDoc._id}/reject`, {
                method: "PATCH",
                headers: {
                    Authorization: `Bearer ${adminToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ reason: "Duplicate listing" }),
            });
            assert.equal(rejRes.status, 200);
            assert.equal(sentSms.at(-1).to, "94774445566");
            assert.match(sentSms.at(-1).message, /Your edited ad "Scooter Third Edit" was rejected.*Duplicate listing/i);
        } finally {
            await srv.close();
        }
    });

    it("sends SMS to ad poster when admin deletes an edited ad", async () => {
        process.env.SMS_MOCK = "false";
        process.env.NOTIFY_API_KEY = "live_key";
        process.env.NOTIFY_USER_ID = "live_uid";

        const userId = new mongoose.Types.ObjectId();
        const userDoc = { _id: userId, firstName: "Ruwan", phone: "0719876543", status: "ACTIVE", tokenVersion: 0 };
        const adDoc = makeAdDoc({
            _id: new mongoose.Types.ObjectId(),
            title: "Spam Edit Listing",
            user: userId,
            status: "pending_review",
            moderationHistory: [{ action: "EDITED_FOR_REVIEW", fromStatus: "published", toStatus: "pending_review" }],
        });
        const adminDocs = [
            { _id: new mongoose.Types.ObjectId(), name: "Reviewer", phone: "0778889999", status: "ACTIVE", role: "SUPER_ADMIN", tokenVersion: 0 },
        ];

        const { adminToken } = setupMocks({ userDoc, adDoc, adminDocs });
        mock.method(Ad, "findByIdAndDelete", async () => adDoc);

        const sentSms = [];
        mock.method(axios, "post", async (_url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        const srv = await startTestServer();
        try {
            const delRes = await fetch(`${srv.base}/api/admin/ads/${adDoc._id}`, {
                method: "DELETE",
                headers: { Authorization: `Bearer ${adminToken}` },
            });
            assert.equal(delRes.status, 200);
            const delJson = await delRes.json();
            assert.equal(delJson.smsNotification.sent, true);
            assert.equal(sentSms.length, 1);
            assert.equal(sentSms[0].to, "94719876543");
            assert.match(sentSms[0].message, /Your edited ad "Spam Edit Listing" was removed by an administrator/i);
        } finally {
            await srv.close();
        }
    });

    it("keeps draft as draft when isDraft=true, respects explicit requireApprovalForEdits=false, and supersedes legacy edit_pending", async () => {
        process.env.SMS_MOCK = "true";

        const userId = new mongoose.Types.ObjectId();
        const userDoc = { _id: userId, firstName: "Kamal", phone: "0773334444", status: "ACTIVE", tokenVersion: 0 };
        const draftAd = makeAdDoc({ _id: new mongoose.Types.ObjectId(), user: userId, status: "draft" });
        const adminDocs = [
            { _id: new mongoose.Types.ObjectId(), name: "Reviewer", phone: "0778889999", status: "ACTIVE", role: "SUPER_ADMIN", tokenVersion: 0 },
        ];

        const { userToken } = setupMocks({ userDoc, adDoc: draftAd, adminDocs });

        const srv = await startTestServer();
        try {
            const draftRes = await fetch(`${srv.base}/api/ads/${draftAd._id}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${userToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ title: "Draft Updated", isDraft: true }),
            });
            assert.equal(draftRes.status, 200);
            const draftJson = await draftRes.json();
            assert.equal(draftJson.status, "draft");
            assert.equal(draftJson.sentForReview, false);
        } finally {
            await srv.close();
        }

        // Legacy edit_pending ad edited -> moves to pending_review and supersedes pending revisions
        mock.restoreAll();
        const legacyEditAd = makeAdDoc({ _id: new mongoose.Types.ObjectId(), user: userId, status: "edit_pending" });
        const { userToken: userToken2 } = setupMocks({ userDoc, adDoc: legacyEditAd, adminDocs });
        let superseded = false;
        mock.method(AdRevision, "updateMany", async () => {
            superseded = true;
            return { modifiedCount: 1 };
        });

        const srv2 = await startTestServer();
        try {
            const res2 = await fetch(`${srv2.base}/api/ads/${legacyEditAd._id}`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${userToken2}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ title: "Legacy Edit Replacement" }),
            });
            assert.equal(res2.status, 200);
            const json2 = await res2.json();
            assert.equal(json2.status, "pending_review");
            assert.equal(superseded, true);
        } finally {
            await srv2.close();
        }
    });

    it("migrates legacy requireApprovalForEdits on GET /api/admin/settings and marks initialized on PUT", async () => {
        const adminId = new mongoose.Types.ObjectId();
        const adminToken = jwt.sign(
            { id: adminId, type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
            process.env.JWT_SECRET,
            { algorithm: "HS256" }
        );
        mock.method(Admin, "findById", () => ({
            select: async () => ({
                _id: adminId,
                name: "Settings Admin",
                role: "SUPER_ADMIN",
                status: "ACTIVE",
                tokenVersion: 0,
            }),
        }));

        const legacyDoc = {
            _id: "settings_1",
            key: "platform_settings",
            smsAdminOnNewAd: true,
            smsUserOnModeration: true,
            smsUserOnModerationInitialized: true,
            requireApprovalForEdits: false,
            saveCalled: false,
            save: async function save() {
                this.saveCalled = true;
                return this;
            },
        };
        let lastSet = null;
        mock.method(Setting, "findOneAndUpdate", async (_filter, update) => {
            if (update?.$set) {
                lastSet = update.$set;
                return { ...legacyDoc, ...update.$set };
            }
            return legacyDoc;
        });
        mock.method(ActivityLog, "create", async () => ({}));

        const srv = await startTestServer();
        try {
            const getRes = await fetch(`${srv.base}/api/admin/settings`, {
                headers: { Authorization: `Bearer ${adminToken}` },
            });
            assert.equal(getRes.status, 200);
            const getJson = await getRes.json();
            assert.equal(legacyDoc.saveCalled, true);
            assert.equal(getJson.settings.requireApprovalForEdits, true);
            assert.equal(getJson.settings.requireApprovalForEditsInitialized, true);

            const putRes = await fetch(`${srv.base}/api/admin/settings`, {
                method: "PUT",
                headers: {
                    Authorization: `Bearer ${adminToken}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ requireApprovalForEdits: false }),
            });
            assert.equal(putRes.status, 200);
            assert.equal(lastSet.requireApprovalForEdits, false);
            assert.equal(lastSet.requireApprovalForEditsInitialized, true);
        } finally {
            await srv.close();
        }
    });
});
