import { describe, it, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import axios from "axios";

process.env.NODE_ENV = "test";
process.env.SMS_MOCK = "true";
process.env.JWT_SECRET = "weligama_ads_totp_test_secret";
process.env.ADMIN_2FA_ENABLED = "true";
process.env.MONGO_URI = "";

import app from "../server.js";
import Admin from "../models/Admin.js";
import OTP from "../models/OTP.js";
import ActivityLog from "../models/ActivityLog.js";
import {
    generateTotpSecret,
    formatManualTotpKey,
    generateTotpAtStep,
    generateTotpCode,
    verifyTotpCode,
    buildOtpAuthUrl,
    generateQrDataUrl,
    encryptTotpSecret,
    decryptTotpSecret,
    generateBackupCodes,
    verifyAndConsumeBackupCode,
} from "../utils/totpService.js";

const startTestServer = async () => {
    const server = app.listen(0);
    const { port } = server.address();
    return {
        base: `http://127.0.0.1:${port}`,
        close: () => new Promise((resolve) => server.close(resolve)),
    };
};

const wrapMongooseQuery = (doc) => ({
    select: async () => doc,
});

describe("Google Authenticator TOTP 2FA for Admin & Super Admin", () => {
    afterEach(() => {
        mock.restoreAll();
        process.env.ADMIN_2FA_ENABLED = "true";
    });

    it("implements RFC 6238 TOTP vectors, AES-256-GCM secret encryption, QR data URL, replay protection, and backup codes", async () => {
        // RFC 6238 SHA-1 test vector for ASCII "12345678901234567890"
        const rfcSecret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
        assert.equal(generateTotpAtStep(rfcSecret, Math.floor(59 / 30)), "287082");
        assert.equal(generateTotpAtStep(rfcSecret, Math.floor(1111111109 / 30)), "081804");
        assert.equal(generateTotpAtStep(rfcSecret, Math.floor(1234567890 / 30)), "005924");

        // Generated secret & QR code
        const secret = generateTotpSecret();
        assert.equal(secret.length, 32);
        const manualKey = formatManualTotpKey(secret);
        assert.equal(manualKey.replace(/\s+/g, ""), secret);

        const otpauth = buildOtpAuthUrl({ secret, accountName: "admin@weligamaads.lk" });
        assert.match(otpauth, /^otpauth:\/\/totp\/WeligamaAds:admin%40weligamaads\.lk\?/);
        assert.match(otpauth, new RegExp(`secret=${secret}`));
        assert.match(otpauth, /issuer=WeligamaAds/);

        const qrDataUrl = await generateQrDataUrl(otpauth);
        assert.match(qrDataUrl, /^data:image\/png;base64,/);

        // Encryption at rest & tamper resistance
        const encrypted = encryptTotpSecret(secret);
        assert.ok(encrypted.startsWith("v1:"));
        assert.equal(decryptTotpSecret(encrypted), secret);
        assert.throws(() => decryptTotpSecret(`${encrypted.slice(0, -2)}00`));

        // Replay protection
        const now = 1_700_000_000_000;
        const code = generateTotpCode(secret, now);
        const firstCheck = verifyTotpCode(secret, code, { window: 1, timestampMs: now });
        assert.equal(firstCheck.valid, true);
        const replayCheck = verifyTotpCode(secret, code, {
            window: 1,
            lastUsedStep: firstCheck.step,
            timestampMs: now,
        });
        assert.equal(replayCheck.valid, false);
        assert.equal(replayCheck.replayed, true);

        // Backup codes
        const { plainCodes, storedEntries } = generateBackupCodes(8);
        assert.equal(plainCodes.length, 8);
        assert.equal(storedEntries.length, 8);
        const consumeFirst = verifyAndConsumeBackupCode(storedEntries, plainCodes[0]);
        assert.equal(consumeFirst.valid, true);
        assert.equal(consumeFirst.remainingCount, 7);
        const reuseFirst = verifyAndConsumeBackupCode(storedEntries, plainCodes[0]);
        assert.equal(reuseFirst.valid, false);
    });

    it("removes SMS OTP from admin/super-admin login and guides first-time Google Authenticator QR linking", async () => {
        const passwordHash = await bcrypt.hash("SuperSecret#1", 10);
        const adminDoc = {
            _id: "65f999999999999999999991",
            name: "Weligama Super Admin",
            email: "super@weligamaads.lk",
            phone: "0776889699",
            mobile: "0776889699",
            password: passwordHash,
            role: "SUPER_ADMIN",
            permissions: [],
            useCustomPermissions: false,
            status: "ACTIVE",
            tokenVersion: 0,
            requireOtp: true,
            totpEnabled: false,
            totpSecret: null,
            totpPendingSecret: null,
            totpPendingCreatedAt: null,
            totpVerifiedAt: null,
            totpLastUsedStep: null,
            totpFailedAttempts: 0,
            totpLockedUntil: null,
            totpBackupCodes: [],
            lastLoginAt: null,
            matchPassword: async (pw) => bcrypt.compare(pw, passwordHash),
            save: async function () {
                return this;
            },
        };

        let smsCalled = false;
        let otpCreateCalled = false;
        mock.method(axios, "post", async () => {
            smsCalled = true;
            return { data: { status: "success" } };
        });
        mock.method(OTP, "create", async () => {
            otpCreateCalled = true;
            return {};
        });
        mock.method(Admin, "findOne", () => wrapMongooseQuery(adminDoc));
        mock.method(Admin, "findById", () => wrapMongooseQuery(adminDoc));
        mock.method(ActivityLog, "create", async () => ({}));

        const srv = await startTestServer();
        try {
            // 1. Legacy SMS login OTP routes are removed (unmatched /api/admin/* falls through to adminProtect 401)
            const oldVerify = await fetch(`${srv.base}/api/admin/verify-login-otp`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ adminId: adminDoc._id, otp: "123456" }),
            });
            assert.equal(oldVerify.status, 401);
            const oldVerifyData = await oldVerify.json();
            assert.equal(oldVerifyData.message, "Admin authentication required");

            // 2. Super Admin password login prompts Google Authenticator setup (no SMS sent!)
            const loginRes = await fetch(`${srv.base}/api/admin/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ identifier: "0776889699", password: "SuperSecret#1" }),
            });
            assert.equal(loginRes.status, 200);
            const loginData = await loginRes.json();
            assert.equal(loginData.success, true);
            assert.equal(loginData.requires2FASetup, true);
            assert.equal(loginData.requiresOTP, undefined);
            assert.equal(loginData.twoFactorMethod, "GOOGLE_AUTHENTICATOR");
            assert.ok(loginData.challengeToken);
            assert.match(loginData.qrCodeDataUrl, /^data:image\/png;base64,/);
            assert.ok(loginData.manualEntryKey);
            assert.equal(smsCalled, false);
            assert.equal(otpCreateCalled, false);

            // 3. Challenge token must NOT authenticate protected admin API routes
            const bypassAttempt = await fetch(`${srv.base}/api/admin/profile`, {
                headers: { Authorization: `Bearer ${loginData.challengeToken}` },
            });
            assert.equal(bypassAttempt.status, 401);

            // 4. Reject invalid 6-digit code during QR linking
            const badSetup = await fetch(`${srv.base}/api/admin/2fa/setup-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code: "000000" }),
            });
            assert.equal(badSetup.status, 400);

            // 5. Verify valid 6-digit code computed from manual key completes setup & logs in
            const validCode = generateTotpCode(loginData.manualEntryKey);
            const setupOk = await fetch(`${srv.base}/api/admin/2fa/setup-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code: validCode }),
            });
            assert.equal(setupOk.status, 200);
            const setupData = await setupOk.json();
            assert.equal(setupData.success, true);
            assert.ok(setupData.token);
            assert.equal(setupData.admin.totpEnabled, true);
            assert.equal(setupData.backupCodes.length, 8);
            assert.equal(adminDoc.totpEnabled, true);
            assert.ok(adminDoc.totpSecret);

            // 6. Full admin JWT accesses protected routes
            const profileRes = await fetch(`${srv.base}/api/admin/profile`, {
                headers: { Authorization: `Bearer ${setupData.token}` },
            });
            assert.equal(profileRes.status, 200);
        } finally {
            await srv.close();
        }
    });

    it("verifies Google Authenticator codes and single-use backup codes on subsequent admin logins, with replay & lockout protection", async () => {
        const passwordHash = await bcrypt.hash("AdminPass#2", 10);
        const rawSecret = generateTotpSecret();
        const { plainCodes, storedEntries } = generateBackupCodes(8);

        const adminDoc = {
            _id: "65f999999999999999999992",
            name: "Operations Admin",
            email: "ops@weligamaads.lk",
            phone: "0771112233",
            mobile: "0771112233",
            password: passwordHash,
            role: "ADMIN",
            permissions: [],
            useCustomPermissions: false,
            status: "ACTIVE",
            tokenVersion: 0,
            totpEnabled: true,
            totpSecret: encryptTotpSecret(rawSecret),
            totpVerifiedAt: new Date(),
            totpLastUsedStep: null,
            totpFailedAttempts: 0,
            totpLockedUntil: null,
            totpBackupCodes: storedEntries,
            matchPassword: async (pw) => bcrypt.compare(pw, passwordHash),
            markModified: () => {},
            save: async function () {
                return this;
            },
        };

        mock.method(Admin, "findOne", () => wrapMongooseQuery(adminDoc));
        mock.method(Admin, "findById", () => wrapMongooseQuery(adminDoc));
        mock.method(ActivityLog, "create", async () => ({}));

        const srv = await startTestServer();
        try {
            // 1. Login returns requires2FA challenge
            const loginRes = await fetch(`${srv.base}/api/admin/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ identifier: "ops@weligamaads.lk", password: "AdminPass#2" }),
            });
            const loginData = await loginRes.json();
            assert.equal(loginRes.status, 200);
            assert.equal(loginData.requires2FA, true);
            assert.equal(loginData.twoFactorMethod, "GOOGLE_AUTHENTICATOR");
            assert.ok(loginData.challengeToken);

            // 2. Valid TOTP code signs in
            const code = generateTotpCode(rawSecret);
            const verifyRes = await fetch(`${srv.base}/api/admin/2fa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code }),
            });
            assert.equal(verifyRes.status, 200);
            const verifyData = await verifyRes.json();
            assert.ok(verifyData.token);

            // 3. Replaying the same TOTP code within the same 30s step is rejected
            const replayRes = await fetch(`${srv.base}/api/admin/2fa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code }),
            });
            assert.equal(replayRes.status, 400);

            // 4. Backup recovery code signs in once and cannot be reused
            const backupRes = await fetch(`${srv.base}/api/admin/2fa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code: plainCodes[0] }),
            });
            assert.equal(backupRes.status, 200);
            const backupData = await backupRes.json();
            assert.equal(backupData.usedBackupCode, true);
            assert.equal(backupData.remainingBackupCodes, 7);

            const backupReuseRes = await fetch(`${srv.base}/api/admin/2fa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code: plainCodes[0] }),
            });
            assert.equal(backupReuseRes.status, 400);

            // 5. Lockout after repeated invalid attempts
            adminDoc.totpFailedAttempts = 3;
            const fourthInvalid = await fetch(`${srv.base}/api/admin/2fa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code: "999999" }),
            });
            assert.equal(fourthInvalid.status, 400);
            const fifthInvalid = await fetch(`${srv.base}/api/admin/2fa/verify-login`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ challengeToken: loginData.challengeToken, code: "999999" }),
            });
            assert.equal(fifthInvalid.status, 429);
        } finally {
            await srv.close();
        }
    });

    it("supports authenticated 2FA re-linking, recovery code regeneration, and Super Admin staff 2FA reset", async () => {
        const passwordHash = await bcrypt.hash("MyPass#123", 10);
        const superAdminDoc = {
            _id: "65f999999999999999999993",
            name: "Super Admin",
            email: "sa@weligamaads.lk",
            phone: "0770001111",
            mobile: "0770001111",
            password: passwordHash,
            role: "SUPER_ADMIN",
            permissions: [],
            status: "ACTIVE",
            tokenVersion: 0,
            totpEnabled: false,
            totpSecret: null,
            totpPendingSecret: null,
            totpPendingCreatedAt: null,
            totpBackupCodes: [],
            matchPassword: async (pw) => bcrypt.compare(pw, passwordHash),
            save: async function () {
                return this;
            },
        };
        const staffDoc = {
            _id: "65f999999999999999999994",
            name: "Staff Admin",
            email: "staff@weligamaads.lk",
            phone: "0772223344",
            mobile: "0772223344",
            role: "ADMIN",
            permissions: [],
            status: "ACTIVE",
            tokenVersion: 0,
            totpEnabled: true,
            totpSecret: encryptTotpSecret(generateTotpSecret()),
            totpVerifiedAt: new Date(),
            totpLastUsedStep: 123,
            totpBackupCodes: [{ codeHash: "abc", usedAt: null }],
            save: async function () {
                return this;
            },
        };

        const superToken = jwt.sign(
            { id: superAdminDoc._id, type: "ADMIN", role: "SUPER_ADMIN", tokenVersion: 0 },
            process.env.JWT_SECRET,
            { algorithm: "HS256" }
        );

        mock.method(Admin, "findById", (id) => {
            const target = String(id) === staffDoc._id ? staffDoc : superAdminDoc;
            return {
                select: async () => target,
                then: (resolve) => resolve(target),
            };
        });
        mock.method(ActivityLog, "create", async () => ({}));

        const srv = await startTestServer();
        try {
            // 1. Setup init rejects wrong password
            const badInit = await fetch(`${srv.base}/api/admin/2fa/setup/init`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${superToken}`,
                },
                body: JSON.stringify({ currentPassword: "wrong" }),
            });
            assert.equal(badInit.status, 400);

            // 2. Setup init succeeds with valid password
            const goodInit = await fetch(`${srv.base}/api/admin/2fa/setup/init`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${superToken}`,
                },
                body: JSON.stringify({ currentPassword: "MyPass#123" }),
            });
            assert.equal(goodInit.status, 200);
            const initData = await goodInit.json();
            assert.match(initData.qrCodeDataUrl, /^data:image\/png;base64,/);

            // 3. Setup verify links Google Authenticator and issues backup codes
            const code = generateTotpCode(initData.manualEntryKey);
            const verifySetup = await fetch(`${srv.base}/api/admin/2fa/setup/verify`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${superToken}`,
                },
                body: JSON.stringify({ code }),
            });
            assert.equal(verifySetup.status, 200);
            const verifySetupData = await verifySetup.json();
            assert.equal(verifySetupData.admin.totpEnabled, true);
            assert.equal(verifySetupData.backupCodes.length, 8);

            // 4. Regenerate backup codes
            const regenRes = await fetch(`${srv.base}/api/admin/2fa/backup-codes/regenerate`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${superToken}`,
                },
                body: JSON.stringify({ currentPassword: "MyPass#123" }),
            });
            assert.equal(regenRes.status, 200);
            const regenData = await regenRes.json();
            assert.equal(regenData.backupCodes.length, 8);

            // 5. Super Admin cannot reset own 2FA via staff endpoint
            const selfReset = await fetch(`${srv.base}/api/admin/staff/${superAdminDoc._id}/reset-2fa`, {
                method: "POST",
                headers: { Authorization: `Bearer ${superToken}` },
            });
            assert.equal(selfReset.status, 400);

            // 6. Super Admin can reset another admin's 2FA
            const staffReset = await fetch(`${srv.base}/api/admin/staff/${staffDoc._id}/reset-2fa`, {
                method: "POST",
                headers: { Authorization: `Bearer ${superToken}` },
            });
            assert.equal(staffReset.status, 200);
            assert.equal(staffDoc.totpEnabled, false);
            assert.equal(staffDoc.totpSecret, null);
            assert.equal(staffDoc.tokenVersion, 1);
        } finally {
            await srv.close();
        }
    });
});
