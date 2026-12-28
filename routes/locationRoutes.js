import express from "express";
import {
    getPublicLocations,
    getAdminLocations,
    createLocation,
    updateLocation,
    deleteLocation,
} from "../controllers/locationController.js";
import { adminProtect, requirePermission } from "../middleware/adminMiddleware.js";
import { PERMISSIONS } from "../config/permissions.js";

const router = express.Router();

router.get("/", getPublicLocations);
router.get(
    "/admin/all",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_LOCATIONS),
    getAdminLocations
);
router.post(
    "/",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_LOCATIONS),
    createLocation
);
router.put(
    "/:id",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_LOCATIONS),
    updateLocation
);
router.delete(
    "/:id",
    adminProtect,
    requirePermission(PERMISSIONS.MANAGE_LOCATIONS),
    deleteLocation
);

export default router;
