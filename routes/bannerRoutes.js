import express from "express";
import {
    getPublicBanners,
    getAdminBanners,
    createBanner,
    updateBanner,
    changeBannerStatus,
    deleteBanner,
} from "../controllers/bannerController.js";
import { adminProtect, requirePermission } from "../middleware/adminMiddleware.js";
import { PERMISSIONS } from "../config/permissions.js";
import { bannerUpload } from "../middleware/upload.js";

export const publicBannerRouter = express.Router();
publicBannerRouter.get("/", getPublicBanners);

export const adminBannerRouter = express.Router();
adminBannerRouter.use(adminProtect, requirePermission(PERMISSIONS.MANAGE_BANNERS));

adminBannerRouter.get("/", getAdminBanners);
adminBannerRouter.post(
    "/",
    bannerUpload.fields([
        { name: "desktopImage", maxCount: 1 },
        { name: "mobileImage", maxCount: 1 },
    ]),
    createBanner
);
adminBannerRouter.put(
    "/:id",
    bannerUpload.fields([
        { name: "desktopImage", maxCount: 1 },
        { name: "mobileImage", maxCount: 1 },
    ]),
    updateBanner
);
adminBannerRouter.patch("/:id/status", changeBannerStatus);
adminBannerRouter.delete("/:id", deleteBanner);
