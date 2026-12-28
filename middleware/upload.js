import multer from "multer";
import { CloudinaryStorage } from "multer-storage-cloudinary";
import cloudinary, { ensureCloudinaryConfigured } from "../config/cloudinary.js";

ensureCloudinaryConfigured();

const storage = new CloudinaryStorage({
    cloudinary,
    params: async () => {
        ensureCloudinaryConfigured();
        return {
            folder: "weligama_ads",
            allowed_formats: ["jpg", "jpeg", "png", "webp"],
        };
    },
});

const imageFileFilter = (req, file, cb) => {
    const allowedMime = ["image/jpeg", "image/png", "image/webp", "image/jpg"];
    const hasSafeExt = /\.(jpe?g|png|webp)$/i.test(String(file.originalname || ""));
    if (allowedMime.includes(file.mimetype) && hasSafeExt) {
        cb(null, true);
    } else {
        cb(new Error("Only JPG, PNG and WebP images are allowed."));
    }
};

const upload = multer({
    storage,
    fileFilter: imageFileFilter,
    limits: { fileSize: 5 * 1024 * 1024, files: 5 },
});

const bannerStorage = new CloudinaryStorage({
    cloudinary,
    params: async (req, file) => {
        ensureCloudinaryConfigured();
        const isMobile = file.fieldname === "mobileImage";
        return {
            folder: "weligama_ads/banners",
            allowed_formats: ["jpg", "jpeg", "png", "webp"],
            resource_type: "image",
            transformation: isMobile
                ? [{ width: 1080, height: 1350, crop: "limit", quality: "auto" }]
                : [{ width: 1920, height: 700, crop: "limit", quality: "auto" }],
        };
    },
});

export const bannerUpload = multer({
    storage: bannerStorage,
    fileFilter: imageFileFilter,
    limits: { fileSize: 5 * 1024 * 1024 },
});

const categoryStorage = new CloudinaryStorage({
    cloudinary,
    params: async () => {
        ensureCloudinaryConfigured();
        return {
            folder: "weligama_ads/categories",
            allowed_formats: ["jpg", "jpeg", "png", "webp"],
            transformation: [{ width: 600, height: 600, crop: "limit", quality: "auto" }],
        };
    },
});

export const categoryUpload = multer({
    storage: categoryStorage,
    fileFilter: imageFileFilter,
    limits: { fileSize: 3 * 1024 * 1024 },
});

export default upload;
