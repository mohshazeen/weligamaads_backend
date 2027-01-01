import "./config/env.js";
import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import { pathToFileURL } from "url";

import connectDB from "./config/db.js";
import startAutoPublishAds from "./utils/autoPublishAds.js";
import { ensureSeededData } from "./utils/seedDefaults.js";

import authRoutes from "./routes/authRoutes.js";
import adRoutes from "./routes/adRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import analyticsRoutes from "./routes/analyticsRoutes.js";
import { publicBannerRouter, adminBannerRouter } from "./routes/bannerRoutes.js";
import { categoryRouter, attributeRouter } from "./routes/categoryRoutes.js";
import locationRoutes from "./routes/locationRoutes.js";
import publicExtrasRoutes from "./routes/publicExtrasRoutes.js";
import { getBootstrapData } from "./controllers/bootstrapController.js";
import { renderAdSharePage, renderSitemapXml, renderRobotsTxt } from "./controllers/shareController.js";
import compressionMiddleware from "./middleware/compression.js";

const app = express();
app.disable("x-powered-by");

// OWASP ASVS security headers
app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(self), camera=(), microphone=()");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    if (!req.path.startsWith("/share/")) {
        res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    }
    if (process.env.NODE_ENV === "production") {
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
});

const sanitizePayload = (obj) => {
    if (!obj || typeof obj !== "object") return obj;
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i += 1) {
            sanitizePayload(obj[i]);
        }
        return obj;
    }
    for (const key of Object.keys(obj)) {
        if (
            key.startsWith("$") ||
            key.includes(".") ||
            key === "__proto__" ||
            key === "constructor" ||
            key === "prototype"
        ) {
            delete obj[key];
            continue;
        }
        if (obj[key] && typeof obj[key] === "object") {
            sanitizePayload(obj[key]);
        }
    }
    return obj;
};

const allowedOrigins = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5173",
    "https://weligamaads.vercel.app",
    "https://weligamaads.lk",
    "https://www.weligamaads.lk",
];
if (process.env.CLIENT_URL) {
    allowedOrigins.push(process.env.CLIENT_URL.replace(/\/+$/, ""));
}

const isAllowedVercelPreview = (origin) =>
    /^https:\/\/weligamaads(?:-[a-z0-9-]+)?\.vercel\.app$/i.test(origin);

const corsOptions = {
    origin: function (origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin) || isAllowedVercelPreview(origin)) {
            return callback(null, true);
        }
        if (process.env.NODE_ENV !== "production") {
            return callback(null, true);
        }
        console.log("[CORS] Blocked origin:", origin);
        callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
};

app.use(compressionMiddleware);
app.use(cors(corsOptions));
app.options("*", cors(corsOptions));
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

// Block MongoDB query operator injection and prototype pollution keys
app.use((req, res, next) => {
    sanitizePayload(req.body);
    sanitizePayload(req.query);
    sanitizePayload(req.params);
    next();
});

// Routes
app.get("/api/bootstrap", getBootstrapData);
app.use("/api/auth", authRoutes);
app.use("/api/ads", adRoutes);
app.use("/api/banners", publicBannerRouter);
app.use("/api/categories", categoryRouter);
app.use("/api/attributes", attributeRouter);
app.use("/api/locations", locationRoutes);
app.use("/api", publicExtrasRoutes);

app.use("/api/admin/banners", adminBannerRouter);
app.use("/api/admin/analytics", analyticsRoutes);
app.use("/api/admin", adminRoutes);

// Crawler-accessible server-rendered OG route & SEO feeds
app.get("/share/ad/:id", renderAdSharePage);
app.get("/sitemap.xml", renderSitemapXml);
app.get("/api/sitemap.xml", renderSitemapXml);
app.get("/robots.txt", renderRobotsTxt);

app.get("/", (req, res) => {
    res.send("WeligamaAds API is running");
});

app.get("/api/health", (req, res) => {
    res.json({
        success: true,
        status: "OK",
        database: mongoose.connection.readyState === 1 ? "connected" : "disconnected",
        timestamp: new Date().toISOString(),
    });
});

app.use((err, req, res, next) => {
    console.error("Server error:", err.message);
    if (
        err.code === "LIMIT_FILE_SIZE" ||
        err.name === "MulterError" ||
        String(err.message || "").includes("Only JPG, PNG and WebP images")
    ) {
        return res.status(400).json({ success: false, message: err.message || "Invalid file upload" });
    }
    if (err.type === "entity.parse.failed" || err instanceof SyntaxError) {
        return res.status(400).json({ success: false, message: "Invalid JSON payload" });
    }
    if (err.name === "CastError") {
        return res.status(404).json({ success: false, message: "Record not found" });
    }
    const status = err.statusCode || (Number.isInteger(err.http_code) ? err.http_code : 500);
    const message =
        status >= 500
            ? "Internal server error"
            : err.message || "Request rejected";
    res.status(status).json({
        success: false,
        message,
    });
});

const PORT = process.env.PORT || 5000;

export const startServer = async () => {
    try {
        const connected = await connectDB();
        if (connected) {
            await ensureSeededData();
        }
    } catch (err) {
        console.error("[DB] Initial MongoDB connection error:", err.message);
    }

    mongoose.connection.on("disconnected", () => {
        console.warn("[DB] MongoDB disconnected. Reconnecting...");
        setTimeout(() => {
            connectDB().catch((err) => console.error("[DB] Reconnect failed:", err.message));
        }, 3000);
    });

    startAutoPublishAds();

    return app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
};

const isMainModule =
    process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
    startServer().catch((err) => {
        console.error("[SERVER] Failed to start server:", err);
        process.exit(1);
    });
}

export default app;
