import express from "express";
import {
    getPublicCategories,
    getAdminCategories,
    createCategory,
    updateCategory,
    deleteCategory,
    getPublicAttributes,
    getAdminAttributes,
    createAttribute,
    updateAttribute,
    deleteAttribute,
} from "../controllers/categoryController.js";
import { adminProtect, requirePermission } from "../middleware/adminMiddleware.js";
import { PERMISSIONS } from "../config/permissions.js";
import { categoryUpload } from "../middleware/upload.js";

export const categoryRouter = express.Router();
categoryRouter.get("/", getPublicCategories);
categoryRouter.get(
    "/admin/all",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_CATEGORIES),
    getAdminCategories
);
categoryRouter.post(
    "/",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_CATEGORIES),
    categoryUpload.single("image"),
    createCategory
);
categoryRouter.put(
    "/:id",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_CATEGORIES),
    categoryUpload.single("image"),
    updateCategory
);
categoryRouter.delete(
    "/:id",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_CATEGORIES),
    deleteCategory
);

export const attributeRouter = express.Router();
attributeRouter.get("/", getPublicAttributes);
attributeRouter.get(
    "/admin/all",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_ATTRIBUTES),
    getAdminAttributes
);
attributeRouter.post(
    "/",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_ATTRIBUTES),
    createAttribute
);
attributeRouter.put(
    "/:id",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_ATTRIBUTES),
    updateAttribute
);
attributeRouter.delete(
    "/:id",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_ATTRIBUTES),
    deleteAttribute
);
