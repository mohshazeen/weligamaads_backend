import cron from "node-cron";
import Ad from "../models/Ad.js";

const startAutoPublishAds = () => {
    cron.schedule("*/1 * * * *", async () => {
        try {
            const now = new Date();

            console.log("⏱ Checking at:", now.toLocaleTimeString());

            // 🔍 debug pending ads
            const pendingAds = await Ad.find({ status: "pending" });
            console.log("🟡 Pending ads count:", pendingAds.length);

            // ✅ use publishAt (IMPORTANT)
            const result = await Ad.updateMany(
                {
                    status: "pending",
                    publishAt: { $lte: now }
                },
                {
                    $set: { status: "approved" }
                }
            );

            if (result.modifiedCount > 0) {
                console.log(`✅ ${result.modifiedCount} ads auto-approved`);
            }

        } catch (error) {
            console.error("❌ Auto publish error:", error.message);
        }
    });
};

export default startAutoPublishAds;