import axios from "axios";
import Admin from "../models/Admin.js";
import Setting from "../models/Setting.js";

/**
 * Normalizes Sri Lankan mobile numbers to 947XXXXXXXX (or 94XXXXXXXXX).
 */
export const normalizeMobile = (mobile) => {
    if (!mobile) {
        throw new Error("Mobile number is required");
    }

    let number = String(mobile)
        .replace(/[\s\-().]+/g, "")
        .trim();

    if (number.startsWith("+")) {
        number = number.substring(1);
    }

    if (number.startsWith("0")) {
        number = `94${number.substring(1)}`;
    } else if (/^7\d{8}$/.test(number)) {
        number = `94${number}`;
    }

    if (!/^94\d{9}$/.test(number)) {
        throw new Error(`Invalid phone format: ${mobile}`);
    }

    return number;
};

/**
 * Sends SMS via Notify.lk. Falls back cleanly to mock logging if API key is missing or SMS_MOCK=true.
 */
export const sendNotifySMS = async (phone, message) => {
    const formattedPhone = normalizeMobile(phone);
    const apiKey = (process.env.NOTIFY_API_KEY || "").trim();
    const userId = (process.env.NOTIFY_USER_ID || "").trim();
    const senderId =
        (process.env.NOTIFY_SENDER_ID || "WeligamaAds").replace(/^["']|["']$/g, "").trim() ||
        "WeligamaAds";

    const isMock =
        process.env.SMS_MOCK === "true" ||
        !apiKey ||
        !userId ||
        apiKey.toLowerCase().includes("your");

    if (isMock) {
        console.log(`[SMS MOCK] From: ${senderId} | To: ${formattedPhone} | Message: ${message}`);
        return {
            status: "success",
            mock: true,
            to: formattedPhone,
            message,
        };
    }

    const payload = {
        user_id: userId,
        api_key: apiKey,
        sender_id: senderId,
        to: formattedPhone,
        message,
    };

    console.log(`[SMS] Dispatching via Notify.lk from "${senderId}" -> ${formattedPhone}`);

    const response = await axios.post("https://app.notify.lk/api/v1/send", payload, {
        timeout: 10000,
    });

    if (response.data?.status !== "success") {
        throw new Error(response.data?.message || "Notify.lk rejected SMS");
    }

    return response.data;
};

/**
 * Fetches normalized unique phone numbers of ALL active admins in the database.
 */
export const getAllActiveAdminPhones = async () => {
    const activeAdmins = await Admin.find({ status: "ACTIVE" }).select("name phone mobile");
    const uniquePhones = new Map();

    for (const admin of activeAdmins) {
        const rawPhone = admin.phone || admin.mobile;
        if (!rawPhone) continue;
        try {
            const normalized = normalizeMobile(rawPhone);
            if (!uniquePhones.has(normalized)) {
                uniquePhones.set(normalized, {
                    phone: normalized,
                    name: admin.name || "Admin",
                });
            }
        } catch (err) {
            console.warn(`[SMS] Skipping invalid phone for admin "${admin.name}": ${err.message}`);
        }
    }

    return Array.from(uniquePhones.values());
};

/**
 * Sends SMS notification to ALL active admins whenever an ad is received for review.
 * Never throws so ad submission is never blocked by third-party SMS outages.
 */
export const notifyAllActiveAdminsAdForReview = async (ad, { isResubmission = false } = {}) => {
    try {
        const settings = await Setting.findOne({ key: "platform_settings" }).lean();
        if (settings && settings.smsAdminOnNewAd === false) {
            return { sent: 0, failed: 0, skipped: true, reason: "Disabled in settings" };
        }

        const recipients = await getAllActiveAdminPhones();
        if (recipients.length === 0) {
            console.warn("[SMS] No active admins with valid phone numbers found.");
            return { sent: 0, failed: 0, recipients: [] };
        }

        const rawTitle = ad?.title || ad?.propertyType || "New Listing";
        const shortTitle = rawTitle.length > 35 ? `${rawTitle.slice(0, 32)}...` : rawTitle;
        const area = ad?.location ? ` in ${ad.location}` : "";
        const category = ad?.category ? ` [${ad.category}]` : "";
        const prefix = isResubmission ? "Updated ad" : "New ad";

        const message = `WeligamaAds Alert: ${prefix} "${shortTitle}"${category}${area} received for review. Please log in to the admin dashboard to review.`;

        const results = await Promise.allSettled(
            recipients.map((recipient) => sendNotifySMS(recipient.phone, message))
        );

        let sent = 0;
        let failed = 0;
        results.forEach((result, idx) => {
            if (result.status === "fulfilled") {
                sent += 1;
            } else {
                failed += 1;
                console.error(
                    `[SMS] Failed sending admin alert to ${recipients[idx].phone}:`,
                    result.reason?.message || result.reason
                );
            }
        });

        console.log(`[SMS] Admin review alert dispatched -> sent: ${sent}, failed: ${failed}`);
        return { sent, failed, total: recipients.length };
    } catch (err) {
        console.error("[SMS] Unexpected error notifying active admins:", err.message);
        return { sent: 0, failed: 1, error: err.message };
    }
};
