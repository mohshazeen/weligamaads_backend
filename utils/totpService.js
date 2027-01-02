import crypto from "crypto";
import QRCode from "qrcode";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const BACKUP_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const TOTP_ISSUER = "WeligamaAds";
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;

const getEncryptionKey = () => {
    const rawKey = process.env.TOTP_ENCRYPTION_KEY || process.env.JWT_SECRET || "";
    if (!rawKey) {
        throw new Error("Server authentication configuration error");
    }
    return crypto.createHash("sha256").update(`weligamaads:totp:v1:${rawKey}`).digest();
};

export const encodeBase32 = (buffer) => {
    const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    let bits = 0;
    let value = 0;
    let output = "";

    for (const byte of bytes) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }

    if (bits > 0) {
        output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }

    return output;
};

export const decodeBase32 = (input) => {
    const clean = String(input || "")
        .toUpperCase()
        .replace(/[\s\-=]+/g, "");
    if (!clean) {
        throw new Error("TOTP secret is empty");
    }

    let bits = 0;
    let value = 0;
    const bytes = [];

    for (const ch of clean) {
        const idx = BASE32_ALPHABET.indexOf(ch);
        if (idx === -1) {
            throw new Error("Invalid Base32 character in TOTP secret");
        }
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }

    return Buffer.from(bytes);
};

export const generateTotpSecret = (byteLength = 20) => {
    return encodeBase32(crypto.randomBytes(byteLength));
};

export const formatManualTotpKey = (secret) => {
    const clean = String(secret || "")
        .toUpperCase()
        .replace(/[\s\-=]+/g, "");
    return clean.replace(/(.{4})/g, "$1 ").trim();
};

export const generateTotpAtStep = (base32Secret, step, digits = TOTP_DIGITS) => {
    const key = decodeBase32(base32Secret);
    const counter = Buffer.alloc(8);
    let c = BigInt(step);
    for (let i = 7; i >= 0; i -= 1) {
        counter[i] = Number(c & 0xffn);
        c >>= 8n;
    }

    const hmac = crypto.createHmac("sha1", key).update(counter).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binaryCode =
        ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);

    const mod = 10 ** digits;
    return String(binaryCode % mod).padStart(digits, "0");
};

export const generateTotpCode = (base32Secret, timestampMs = Date.now(), period = TOTP_PERIOD_SECONDS) => {
    const step = Math.floor(timestampMs / 1000 / period);
    return generateTotpAtStep(base32Secret, step);
};

export const verifyTotpCode = (
    base32Secret,
    code,
    { window = 1, lastUsedStep = null, timestampMs = Date.now(), period = TOTP_PERIOD_SECONDS } = {}
) => {
    const sanitized = String(code || "").replace(/[\s-]+/g, "").trim();
    if (!/^\d{6}$/.test(sanitized)) {
        return { valid: false, step: null, replayed: false };
    }

    const currentStep = Math.floor(timestampMs / 1000 / period);
    const inputBuf = Buffer.from(sanitized, "utf8");
    let matchedStep = null;
    let matchedReplayed = false;

    for (let offset = -window; offset <= window; offset += 1) {
        const candidateStep = currentStep + offset;
        if (candidateStep < 0) continue;

        const expected = generateTotpAtStep(base32Secret, candidateStep);
        const expectedBuf = Buffer.from(expected, "utf8");

        if (expectedBuf.length === inputBuf.length && crypto.timingSafeEqual(inputBuf, expectedBuf)) {
            if (lastUsedStep !== null && lastUsedStep !== undefined && candidateStep <= Number(lastUsedStep)) {
                matchedReplayed = true;
            } else if (matchedStep === null) {
                matchedStep = candidateStep;
            }
        }
    }

    if (matchedStep !== null) {
        return { valid: true, step: matchedStep, replayed: false };
    }

    return { valid: false, step: null, replayed: matchedReplayed };
};

export const buildOtpAuthUrl = ({ secret, accountName, issuer = TOTP_ISSUER }) => {
    const cleanIssuer = String(issuer || TOTP_ISSUER).trim();
    const cleanAccount = String(accountName || "Admin").trim();
    const label = `${encodeURIComponent(cleanIssuer)}:${encodeURIComponent(cleanAccount)}`;
    const params = new URLSearchParams({
        secret: String(secret).replace(/[\s\-=]+/g, "").toUpperCase(),
        issuer: cleanIssuer,
        algorithm: "SHA1",
        digits: String(TOTP_DIGITS),
        period: String(TOTP_PERIOD_SECONDS),
    });
    return `otpauth://totp/${label}?${params.toString()}`;
};

export const generateQrDataUrl = async (otpauthUrl) => {
    return QRCode.toDataURL(otpauthUrl, {
        width: 240,
        margin: 2,
        errorCorrectionLevel: "M",
        color: {
            dark: "#0F172A",
            light: "#FFFFFF",
        },
    });
};

export const encryptTotpSecret = (plainSecret) => {
    const clean = String(plainSecret || "")
        .toUpperCase()
        .replace(/[\s\-=]+/g, "");
    if (!clean) throw new Error("Cannot encrypt empty TOTP secret");

    const key = getEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
};

export const decryptTotpSecret = (storedValue) => {
    const raw = String(storedValue || "").trim();
    if (!raw) throw new Error("Missing encrypted TOTP secret");

    if (!raw.startsWith("v1:")) {
        // Fallback if a raw Base32 secret was seeded manually
        decodeBase32(raw);
        return raw.toUpperCase().replace(/[\s\-=]+/g, "");
    }

    const parts = raw.split(":");
    if (parts.length !== 4) {
        throw new Error("Malformed encrypted TOTP secret");
    }

    const [, ivHex, tagHex, dataHex] = parts;
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataHex, "hex")),
        decipher.final(),
    ]);
    return decrypted.toString("utf8");
};

export const normalizeBackupCode = (code) =>
    String(code || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");

export const hashBackupCode = (code) => {
    const normalized = normalizeBackupCode(code);
    return crypto.createHash("sha256").update(`weligamaads:backup:${normalized}`).digest("hex");
};

export const generateBackupCodes = (count = 8) => {
    const plainCodes = [];
    const storedEntries = [];

    for (let i = 0; i < count; i += 1) {
        let code = "";
        for (let j = 0; j < 8; j += 1) {
            code += BACKUP_CODE_ALPHABET[crypto.randomInt(0, BACKUP_CODE_ALPHABET.length)];
        }
        const formatted = `${code.slice(0, 4)}-${code.slice(4)}`;
        plainCodes.push(formatted);
        storedEntries.push({
            codeHash: hashBackupCode(formatted),
            usedAt: null,
        });
    }

    return { plainCodes, storedEntries };
};

export const verifyAndConsumeBackupCode = (storedEntries = [], rawInput = "") => {
    const normalized = normalizeBackupCode(rawInput);
    if (!/^[A-Z0-9]{8}$/.test(normalized)) {
        return { valid: false, remainingCount: 0 };
    }

    const inputHashBuf = Buffer.from(hashBackupCode(normalized), "hex");
    let matchedIndex = -1;

    for (let i = 0; i < storedEntries.length; i += 1) {
        const entry = storedEntries[i];
        if (!entry || entry.usedAt || !entry.codeHash) continue;
        const storedBuf = Buffer.from(String(entry.codeHash), "hex");
        if (storedBuf.length === inputHashBuf.length && crypto.timingSafeEqual(inputHashBuf, storedBuf)) {
            if (matchedIndex === -1) {
                matchedIndex = i;
            }
        }
    }

    if (matchedIndex === -1) {
        const remaining = storedEntries.filter((e) => e && !e.usedAt).length;
        return { valid: false, remainingCount: remaining };
    }

    storedEntries[matchedIndex].usedAt = new Date();
    const remainingCount = storedEntries.filter((e) => e && !e.usedAt).length;
    return { valid: true, remainingCount };
};
