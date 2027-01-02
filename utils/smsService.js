import axios from "axios";
import mongoose from "mongoose";
import Admin from "../models/Admin.js";
import Setting from "../models/Setting.js";
import User from "../models/User.js";

const canQueryModel = (Model, methodName) =>
    mongoose.connection.readyState === 1 || Model[methodName] !== mongoose.Model[methodName];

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
    if (!canQueryModel(Admin, "find")) return [];
    const query = Admin.find({ status: "ACTIVE" });
    const activeAdmins =
        typeof query?.select === "function" ? await query.select("name phone mobile") : await query;
    const uniquePhones = new Map();

    for (const admin of activeAdmins || []) {
        if (admin.status && admin.status !== "ACTIVE") continue;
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

const fetchSettingSafely = async () => {
    if (!canQueryModel(Setting, "findOne")) return null;
    const query = Setting.findOne({ key: "platform_settings" });
    return typeof query?.lean === "function" ? await query.lean() : await query;
};

const isNewUserAdminSmsEnabled = (settings) => Boolean(settings && settings.smsAdminOnNewUser === true);

const dispatchSmsToAllActiveAdmins = async (message, alertLabel = "Admin alert") => {
    const recipients = await getAllActiveAdminPhones();
    if (recipients.length === 0) {
        console.warn("[SMS] No active admins with valid phone numbers found.");
        return { sent: 0, failed: 0, recipients: [] };
    }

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
                `[SMS] Failed sending ${alertLabel} to ${recipients[idx].phone}:`,
                result.reason?.message || result.reason
            );
        }
    });

    console.log(`[SMS] ${alertLabel} dispatched -> sent: ${sent}, failed: ${failed}`);
    return { sent, failed, total: recipients.length };
};

const isPosterModerationSmsDisabled = (settings) => {
    if (!settings || settings.smsUserOnModeration !== false) return false;
    // Preserve enabled default for legacy DB documents created before UI toggle existed
    if (
        settings._id &&
        settings.key === "platform_settings" &&
        settings.smsUserOnModerationInitialized !== true
    ) {
        return false;
    }
    return true;
};

const formatScheduleDate = (publishAt) => {
    if (!publishAt) return "";
    const d = publishAt instanceof Date ? publishAt : new Date(publishAt);
    if (Number.isNaN(d.getTime())) return "";
    try {
        return d.toLocaleString("en-LK", {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "Asia/Colombo",
        });
    } catch {
        return d.toISOString();
    }
};

export const buildAdStatusSmsMessage = (
    ad,
    { status = "", action = "", reason = "", note = "", publishAt = null, isEdit = false } = {}
) => {
    const rawTitle = String(ad?.title || ad?.propertyType || "Your Listing")
        .replace(/\s+/g, " ")
        .trim();
    const shortTitle = rawTitle.length > 40 ? `${rawTitle.slice(0, 37)}...` : rawTitle;

    const rawDetail = String(reason || note || "")
        .replace(/\s+/g, " ")
        .trim();
    const shortDetail = rawDetail.length > 100 ? `${rawDetail.slice(0, 97)}...` : rawDetail;
    const reasonSentence = shortDetail ? ` Reason: ${shortDetail}.` : "";
    const detailsSentence = shortDetail ? ` Details: ${shortDetail}.` : "";
    const adLabel = isEdit ? "Your edited ad" : "Your ad";

    const key = String(action || status || "").toLowerCase().trim();

    switch (key) {
        case "approved": {
            const when = formatScheduleDate(publishAt);
            return when
                ? `WeligamaAds: ${adLabel} "${shortTitle}" has been approved and scheduled to publish on ${when}.`
                : `WeligamaAds: ${adLabel} "${shortTitle}" has been approved.`;
        }
        case "published":
            return isEdit
                ? `WeligamaAds: Your edited ad "${shortTitle}" has been approved and is now live on WeligamaAds.`
                : `WeligamaAds: Great news! Your ad "${shortTitle}" has been approved and is now live on WeligamaAds.`;
        case "reactivated":
            return `WeligamaAds: ${adLabel} "${shortTitle}" has been reactivated and is live again on WeligamaAds.`;
        case "revision_approved":
            return `WeligamaAds: Your edited ad "${shortTitle}" has been approved and is now live on WeligamaAds.`;
        case "revision_rejected":
            return `WeligamaAds: Your edit request for ad "${shortTitle}" was not approved.${reasonSentence} Your previous listing remains live.`;
        case "rejected":
            return `WeligamaAds: ${adLabel} "${shortTitle}" was rejected.${reasonSentence} Please review and update your ad.`;
        case "correction_requested":
        case "need_details":
        case "details_needed":
            return `WeligamaAds: More details needed for ${isEdit ? "your edited ad" : "your ad"} "${shortTitle}".${detailsSentence} Please update and resubmit in My Ads.`;
        case "suspended":
            return `WeligamaAds: ${adLabel} "${shortTitle}" has been suspended.${reasonSentence} Please contact support if needed.`;
        case "deleted":
            return `WeligamaAds: ${adLabel} "${shortTitle}" was removed by an administrator.${reasonSentence}`;
        default: {
            const statusLabel = String(status || action || "updated")
                .replace(/_/g, " ")
                .trim();
            return `WeligamaAds: ${adLabel} "${shortTitle}" status has been updated to "${statusLabel}".${detailsSentence}`;
        }
    }
};

export const resolveAdPosterRecipient = async (ad) => {
    if (!ad) return null;

    let userObj = null;
    const isPopulatedUser = Boolean(
        ad.user &&
        typeof ad.user === "object" &&
        ad.user.phone !== undefined
    );

    if (isPopulatedUser) {
        userObj = ad.user;
    } else if (ad.user && canQueryModel(User, "findById")) {
        const userId = ad.user._id && !ad.user._bsontype ? ad.user._id : ad.user;
        if (userId) {
            try {
                const query = User.findById(userId);
                userObj =
                    typeof query?.select === "function"
                        ? await query.select("phone firstName lastName")
                        : await query;
            } catch (err) {
                console.warn(`[SMS] Unable to load ad poster user (${userId}):`, err.message);
            }
        }
    }

    const candidates = [
        userObj?.phone,
        ad.contactNumber,
        ad.businessInfo?.phone,
        ad.whatsappNumber,
    ];

    for (const rawPhone of candidates) {
        if (!rawPhone) continue;
        try {
            const normalized = normalizeMobile(rawPhone);
            return {
                phone: normalized,
                name: [userObj?.firstName, userObj?.lastName].filter(Boolean).join(" ").trim(),
            };
        } catch {
            // Try next candidate phone number
        }
    }

    return null;
};

/**
 * Sends SMS notification to the ad poster's mobile number when an admin updates an ad's status.
 * Never throws so moderation actions are never blocked by third-party SMS outages.
 */
export const notifyAdPosterOnStatusUpdate = async (
    ad,
    { status = "", action = "", reason = "", note = "", publishAt = null, isEdit = false } = {}
) => {
    try {
        if (!ad) {
            return { sent: false, skipped: true, reason: "Missing advertisement" };
        }

        const settings = await fetchSettingSafely();
        if (isPosterModerationSmsDisabled(settings)) {
            return { sent: false, skipped: true, reason: "Disabled in settings" };
        }

        const recipient = await resolveAdPosterRecipient(ad);
        if (!recipient?.phone) {
            console.warn(`[SMS] No valid poster mobile number found for ad ${ad._id || ""}`);
            return { sent: false, skipped: true, reason: "No valid mobile number" };
        }

        const message = buildAdStatusSmsMessage(ad, {
            status,
            action,
            reason,
            note,
            publishAt,
            isEdit,
        });
        const smsResponse = await sendNotifySMS(recipient.phone, message);

        console.log(
            `[SMS] Ad status update (${action || status}) sent to ${recipient.phone} for ad ${ad._id || ""}`
        );

        return {
            sent: true,
            mock: Boolean(smsResponse?.mock),
            to: recipient.phone,
            message,
        };
    } catch (err) {
        console.error("[SMS] Failed sending ad status update to poster:", err.message);
        return { sent: false, error: err.message };
    }
};

/**
 * Sends SMS notification to ALL active admins whenever an ad is received for review.
 * Never throws so ad submission is never blocked by third-party SMS outages.
 */
export const notifyAllActiveAdminsAdForReview = async (
    ad,
    { isResubmission = false, isEdit = false } = {}
) => {
    try {
        const settings = await fetchSettingSafely();
        if (settings && settings.smsAdminOnNewAd === false) {
            return { sent: 0, failed: 0, skipped: true, reason: "Disabled in settings" };
        }

        const rawTitle = ad?.title || ad?.propertyType || "New Listing";
        const shortTitle = rawTitle.length > 35 ? `${rawTitle.slice(0, 32)}...` : rawTitle;
        const area = ad?.location ? ` in ${ad.location}` : "";
        const category = ad?.category ? ` [${ad.category}]` : "";
        const prefix = isEdit ? "Edited ad" : isResubmission ? "Updated ad" : "New ad";
        const reviewPurpose = isEdit ? "edit review" : "review";

        const message = `WeligamaAds Alert: ${prefix} "${shortTitle}"${category}${area} received for ${reviewPurpose}. Please log in to the admin dashboard to review.`;

        return await dispatchSmsToAllActiveAdmins(message, "Admin review alert");
    } catch (err) {
        console.error("[SMS] Unexpected error notifying active admins:", err.message);
        return { sent: 0, failed: 1, error: err.message };
    }
};

export const buildNewUserAdminSmsMessage = (user = {}) => {
    const fullName =
        [user?.firstName, user?.lastName]
            .filter(Boolean)
            .join(" ")
            .replace(/\s+/g, " ")
            .trim() || "User";
    const shortName = fullName.length > 32 ? `${fullName.slice(0, 29)}...` : fullName;
    const phone = String(user?.phone || "").replace(/\s+/g, "").trim();
    const phonePart = phone ? ` (${phone})` : "";

    const isBusiness = user?.accountType === "business";
    const rawBiz = String(user?.businessName || "").replace(/\s+/g, " ").trim();
    const shortBiz = rawBiz.length > 26 ? `${rawBiz.slice(0, 23)}...` : rawBiz;
    const bizPart = isBusiness
        ? shortBiz
            ? ` [Business: ${shortBiz}]`
            : " [Business]"
        : "";

    const rawArea = String(user?.area || "").replace(/\s+/g, " ").trim();
    const shortArea = rawArea.length > 24 ? `${rawArea.slice(0, 21)}...` : rawArea;
    const areaPart = shortArea ? ` from ${shortArea}` : "";

    return `WeligamaAds Alert: New user "${shortName}"${phonePart}${bizPart}${areaPart} registered on WeligamaAds.`;
};

/**
 * Sends SMS notification to ALL active admins whenever a new user registers.
 * Never throws so registration is never blocked by third-party SMS outages.
 */
export const notifyAllActiveAdminsNewUser = async (user) => {
    try {
        if (!user) {
            return { sent: 0, failed: 0, skipped: true, reason: "Missing user" };
        }

        const settings = await fetchSettingSafely();
        if (!isNewUserAdminSmsEnabled(settings)) {
            return { sent: 0, failed: 0, skipped: true, reason: "Disabled in settings" };
        }

        const message = buildNewUserAdminSmsMessage(user);
        return await dispatchSmsToAllActiveAdmins(message, "New user alert");
    } catch (err) {
        console.error("[SMS] Unexpected error notifying active admins on user registration:", err.message);
        return { sent: 0, failed: 1, error: err.message };
    }
};
