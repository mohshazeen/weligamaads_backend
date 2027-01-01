import cron from "node-cron";
import mongoose from "mongoose";
import Ad from "../models/Ad.js";
import Setting from "../models/Setting.js";
import Notification from "../models/Notification.js";
import { notifyAdPosterOnStatusUpdate } from "./smsService.js";
import { invalidatePublicCache } from "./publicCache.js";

const startAutoPublishAds = () => {
    cron.schedule("*/1 * * * *", async () => {
        try {
            if (mongoose.connection.readyState !== 1) return;
            const now = new Date();
            const settings = await Setting.findOne({ key: "platform_settings" }).lean();

            // 1. Transition scheduled 'approved' ads whose publishAt <= now to 'published'
            if (!settings || settings.autoPublishApprovedAds !== false) {
                const approvedDue = await Ad.find({
                    status: "approved",
                    publishAt: { $lte: now },
                }).select("_id title propertyType user contactNumber whatsappNumber businessInfo");

                if (approvedDue.length > 0) {
                    const ids = approvedDue.map((a) => a._id);
                    await Ad.updateMany(
                        { _id: { $in: ids } },
                        {
                            $set: { status: "published", publishedAt: now },
                            $push: {
                                moderationHistory: {
                                    action: "AUTO_PUBLISHED",
                                    fromStatus: "approved",
                                    toStatus: "published",
                                    note: "Scheduled publish window reached",
                                    actorType: "SYSTEM",
                                    actorName: "Scheduler",
                                    createdAt: now,
                                },
                            },
                        }
                    );

                    const notifications = approvedDue
                        .filter((a) => a.user)
                        .map((a) => ({
                            user: a.user,
                            ad: a._id,
                            type: "AD_PUBLISHED",
                            title: "Advertisement Published",
                            message: `Your advertisement "${a.title || "Listing"}" is now live on WeligamaAds.lk`,
                        }));

                    if (notifications.length > 0) {
                        await Notification.insertMany(notifications).catch(() => {});
                    }
                    invalidatePublicCache(["ads"]);

                    await Promise.allSettled(
                        approvedDue.map((ad) =>
                            notifyAdPosterOnStatusUpdate(ad, {
                                status: "published",
                                action: "published",
                            })
                        )
                    );
                }
            }

            // 2. Optional legacy behavior only if explicitly enabled in settings/env
            if (settings?.autoApproveLegacyPending === true || process.env.ENABLE_LEGACY_AUTO_APPROVE === "true") {
                const result = await Ad.updateMany(
                    {
                        status: "pending",
                        publishAt: { $lte: now },
                    },
                    {
                        $set: { status: "approved", publishedAt: now },
                    }
                );
                if (result.modifiedCount > 0) {
                    invalidatePublicCache(["ads"]);
                    console.log(`[SCHEDULER] ${result.modifiedCount} legacy pending ads auto-approved`);
                }
            }
        } catch (error) {
            console.error("[SCHEDULER] Auto publish error:", error.message);
        }
    });
};

export default startAutoPublishAds;
