import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import mongoose from "mongoose";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "weligama_ads_unit_test_secret";
process.env.CLIENT_URL = "https://www.weligamaads.lk";
process.env.MONGO_URI = "";
process.env.SMS_MOCK = "false";
process.env.NOTIFY_API_KEY = "real_test_notify_key";
process.env.NOTIFY_USER_ID = "real_test_notify_user";
process.env.NOTIFY_SENDER_ID = "WeligamaAds";

import app from "../server.js";
import Admin from "../models/Admin.js";
import User from "../models/User.js";
import OTP from "../models/OTP.js";
import Setting from "../models/Setting.js";
import ActivityLog from "../models/ActivityLog.js";
import {
    buildNewUserAdminSmsMessage,
    notifyAllActiveAdminsNewUser,
} from "../utils/smsService.js";

const startTestServer = async () => {
    const server = app.listen(0);
    const { port } = server.address();
    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

describe("Admin SMS Notification on New User Registration", () => {
    afterEach(() => {
        mock.restoreAll();
    });

    it("formats concise SMS messages for individual and business registrations without sensitive data", () => {
        const individualMsg = buildNewUserAdminSmsMessage({
            firstName: "Kasun",
            lastName: "Perera",
            phone: "0771234567",
            accountType: "individual",
            area: "Weligama",
        });
        assert.match(individualMsg, /Kasun Perera/);
        assert.match(individualMsg, /0771234567/);
        assert.match(individualMsg, /from Weligama/);
        assert.doesNotMatch(individualMsg, /\[Business/);

        const businessMsg = buildNewUserAdminSmsMessage({
            firstName: "Nimal",
            lastName: "Silva",
            phone: "0712223333",
            accountType: "business",
            businessName: "Southern Coast Electronics",
            area: "Mirissa",
        });
        assert.match(businessMsg, /Nimal Silva/);
        assert.match(businessMsg, /\[Business: Southern Coast Electronics\]/);
        assert.match(businessMsg, /from Mirissa/);
    });

    it("sends SMS to ALL active admins on POST /api/auth/register when smsAdminOnNewUser is enabled", async () => {
        const sentSms = [];
        mock.method(axios, "post", async (_url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        mock.method(Setting, "findOne", () => ({
            lean: async () => ({
                _id: new mongoose.Types.ObjectId(),
                key: "platform_settings",
                smsAdminOnNewAd: true,
                smsAdminOnNewUser: true,
            }),
        }));

        mock.method(Admin, "find", () => ({
            select: async () => [
                { name: "Super Admin", phone: "0771112222", status: "ACTIVE" },
                { name: "Moderator One", mobile: "+94 71 333 4444", status: "ACTIVE" },
                { name: "Duplicate Phone Admin", phone: "94771112222", status: "ACTIVE" },
                { name: "Suspended Admin", phone: "0765556666", status: "INACTIVE" },
            ],
        }));

        mock.method(User, "findOne", async () => null);
        mock.method(OTP, "findOne", () => ({
            sort: async () => ({
                _id: new mongoose.Types.ObjectId(),
                verified: true,
                expiresAt: new Date(Date.now() + 60_000),
            }),
        }));
        mock.method(OTP, "deleteOne", async () => ({ deletedCount: 1 }));
        mock.method(User.prototype, "save", async function save() {
            this._id = this._id || new mongoose.Types.ObjectId();
            return this;
        });
        mock.method(ActivityLog, "create", async (doc) => doc);

        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    firstName: "Amal",
                    lastName: "Fernando",
                    phone: "0778889999",
                    password: "StrongPassword123!",
                    accountType: "business",
                    businessName: "Mirissa Motors",
                    area: "Mirissa",
                }),
            });

            assert.equal(res.status, 201);
            const body = await res.json();
            assert.ok(body.token);
            assert.equal(body.user.firstName, "Amal");
            assert.equal(body.user.password, undefined);

            assert.equal(sentSms.length, 2);
            const recipients = sentSms.map((s) => s.to).sort();
            assert.deepEqual(recipients, ["94713334444", "94771112222"]);
            sentSms.forEach((sms) => {
                assert.match(sms.message, /Amal Fernando/);
                assert.match(sms.message, /0778889999/);
                assert.match(sms.message, /Mirissa Motors/);
                assert.equal(sms.message.includes("StrongPassword123!"), false);
            });
        } finally {
            await srv.close();
        }
    });

    it("defaults smsAdminOnNewUser to false (skips admin SMS when unset, missing, or disabled)", async () => {
        const sentSms = [];
        mock.method(axios, "post", async (_url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });

        mock.method(Admin, "find", () => ({
            select: async () => [{ name: "Admin", phone: "0771112222", status: "ACTIVE" }],
        }));

        // 1. Legacy document where smsAdminOnNewUser is unset -> skips SMS
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({
                _id: new mongoose.Types.ObjectId(),
                key: "platform_settings",
                smsAdminOnNewAd: true,
            }),
        }));

        const legacyResult = await notifyAllActiveAdminsNewUser({
            firstName: "Nadeesha",
            lastName: "Kumari",
            phone: "0774445555",
        });
        assert.equal(legacyResult.skipped, true);
        assert.equal(sentSms.length, 0);

        // 2. Explicitly false -> skips SMS
        mock.restoreAll();
        mock.method(axios, "post", async (_url, payload) => {
            sentSms.push(payload);
            return { data: { status: "success" } };
        });
        mock.method(Admin, "find", () => ({
            select: async () => [{ name: "Admin", phone: "0771112222", status: "ACTIVE" }],
        }));
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({
                _id: new mongoose.Types.ObjectId(),
                key: "platform_settings",
                smsAdminOnNewUser: false,
            }),
        }));

        const disabledResult = await notifyAllActiveAdminsNewUser({
            firstName: "Nadeesha",
            lastName: "Kumari",
            phone: "0774445555",
        });
        assert.equal(disabledResult.skipped, true);
        assert.equal(sentSms.length, 0);
    });

    it("never blocks user registration if the SMS provider fails", async () => {
        mock.method(axios, "post", async () => {
            throw new Error("Notify.lk connection timeout");
        });
        mock.method(Setting, "findOne", () => ({
            lean: async () => ({ smsAdminOnNewUser: true, smsAdminOnNewUserInitialized: true }),
        }));
        mock.method(Admin, "find", () => ({
            select: async () => [{ name: "Admin", phone: "0771112222", status: "ACTIVE" }],
        }));
        mock.method(User, "findOne", async () => null);
        mock.method(OTP, "findOne", () => ({
            sort: async () => ({
                _id: new mongoose.Types.ObjectId(),
                verified: true,
                expiresAt: new Date(Date.now() + 60_000),
            }),
        }));
        mock.method(OTP, "deleteOne", async () => ({ deletedCount: 1 }));
        mock.method(User.prototype, "save", async function save() {
            this._id = this._id || new mongoose.Types.ObjectId();
            return this;
        });
        mock.method(ActivityLog, "create", async (doc) => doc);

        const srv = await startTestServer();
        try {
            const res = await fetch(`${srv.base}/api/auth/register`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    firstName: "Saman",
                    lastName: "Jayawardena",
                    phone: "0775554444",
                    password: "StrongPassword123!",
                }),
            });

            assert.equal(res.status, 201);
            const body = await res.json();
            assert.ok(body.token);
            assert.equal(body.user.firstName, "Saman");
        } finally {
            await srv.close();
        }
    });
});
