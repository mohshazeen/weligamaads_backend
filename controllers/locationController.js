import LocationArea from "../models/LocationArea.js";
import ActivityLog from "../models/ActivityLog.js";
import { EXISTING_WELIGAMA_AREAS } from "../config/weligamaAreas.js";

const toSlug = (val) =>
    String(val || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

export const getPublicLocations = async (req, res) => {
    try {
        const areas = await LocationArea.find({ status: "ACTIVE" })
            .sort({ sortOrder: 1, name: 1 })
            .lean();

        if (areas.length === 0) {
            return res.json({
                success: true,
                locations: EXISTING_WELIGAMA_AREAS,
            });
        }

        res.json({
            success: true,
            locations: areas,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load locations" });
    }
};

export const getAdminLocations = async (req, res) => {
    try {
        const locations = await LocationArea.find()
            .sort({ sortOrder: 1, name: 1 })
            .lean();

        res.json({ success: true, locations });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load locations" });
    }
};

export const createLocation = async (req, res) => {
    try {
        const { name, district, lat, lng, description, sortOrder, status } = req.body;
        if (!name || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) {
            return res.status(400).json({
                success: false,
                message: "Location name, valid latitude, and longitude are required",
            });
        }

        const location = await LocationArea.create({
            name: String(name).trim(),
            slug: toSlug(name),
            district: district ? String(district).trim() : "Matara",
            lat: Number(lat),
            lng: Number(lng),
            description: description ? String(description).trim() : "",
            isDefault: false,
            status: status === "INACTIVE" ? "INACTIVE" : "ACTIVE",
            sortOrder: Number(sortOrder) || 50,
        });

        await ActivityLog.create({
            action: "LOCATION_CREATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Added location area: ${location.name}`,
        }).catch(() => {});

        res.status(201).json({ success: true, message: "Location added", location });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({ success: false, message: "Location area already exists" });
        }
        res.status(500).json({ success: false, message: error.message || "Failed to add location" });
    }
};

export const updateLocation = async (req, res) => {
    try {
        const location = await LocationArea.findById(req.params.id);
        if (!location) {
            return res.status(404).json({ success: false, message: "Location not found" });
        }

        const { name, district, lat, lng, description, sortOrder, status } = req.body;
        if (name !== undefined && !location.isDefault) {
            location.name = String(name).trim();
            location.slug = toSlug(name);
        }
        if (district !== undefined) location.district = String(district).trim();
        if (lat !== undefined && Number.isFinite(Number(lat))) location.lat = Number(lat);
        if (lng !== undefined && Number.isFinite(Number(lng))) location.lng = Number(lng);
        if (description !== undefined) location.description = String(description).trim();
        if (sortOrder !== undefined) location.sortOrder = Number(sortOrder) || 0;
        if (status !== undefined) location.status = status === "INACTIVE" ? "INACTIVE" : "ACTIVE";

        await location.save();

        await ActivityLog.create({
            action: "LOCATION_UPDATED",
            actorType: "ADMIN",
            admin: req.admin?._id || null,
            description: `Updated coordinates/settings for area: ${location.name}`,
        }).catch(() => {});

        res.json({ success: true, message: "Location updated", location });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message || "Failed to update location" });
    }
};

export const deleteLocation = async (req, res) => {
    try {
        const location = await LocationArea.findById(req.params.id);
        if (!location) return res.status(404).json({ success: false, message: "Location not found" });
        if (location.isDefault) {
            return res.status(400).json({
                success: false,
                message: "Default WeligamaAds areas cannot be deleted; you may adjust coordinates or mark inactive.",
            });
        }

        await LocationArea.deleteOne({ _id: location._id });
        res.json({ success: true, message: "Location removed" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to delete location" });
    }
};
