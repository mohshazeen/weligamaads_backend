import mongoose from "mongoose";
import Ad from "../models/Ad.js";
import Category from "../models/Category.js";
import LocationArea from "../models/LocationArea.js";
import { PUBLIC_AD_STATUSES } from "./adController.js";

const escapeXml = (value = "") =>
    String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");

const escapeHtml = (value = "") =>
    String(value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");

const safeJsonForScript = (value) =>
    JSON.stringify(value)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\//g, "\\u002f")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");

const optimizeWhatsAppImage = (url, fallback) => {
    if (!url || typeof url !== "string") return fallback;
    const trimmed = url.trim();
    if (!trimmed) return fallback;
    if (trimmed.includes("res.cloudinary.com") && trimmed.includes("/image/upload/")) {
        if (trimmed.includes("w_800") && (trimmed.includes("f_jpg") || trimmed.includes("f_jpeg"))) {
            return trimmed;
        }
        return trimmed
            .replace("/image/upload/", "/image/upload/w_800,h_600,c_fill,g_auto,q_80,f_jpg/")
            .replace(/\.(png|webp|avif|gif)$/i, ".jpg");
    }
    return trimmed;
};

export const renderAdSharePage = async (req, res) => {
    const rawId = String(req.params.id || "").trim();
    const safeId = /^[a-zA-Z0-9_-]+$/.test(rawId) ? rawId : encodeURIComponent(rawId);
    const clientBase = (process.env.CLIENT_URL || "https://weligamaads.lk").replace(/\/+$/, "");
    const publicUrl = `${clientBase}/ad/${safeId}`;
    const fallbackImage = `${clientBase}/favicon.png`;

    let title = "Advertisement on WeligamaAds";
    let metaTitle = "WeligamaAds | Local Marketplace & Business Directory";
    let metaDescription = "Discover local listings, businesses, vehicles, property, electronics, jobs, and services in Weligama.";
    let ogImage = fallbackImage;

    try {
        const ad = /^[a-zA-Z0-9_-]{1,64}$/.test(rawId) ? await Ad.findById(rawId).lean() : null;
        if (ad && PUBLIC_AD_STATUSES.includes(ad.status)) {
            title = ad.propertyType
                ? `${ad.propertyType} for ${ad.purpose === "rent" ? "Rent" : "Sale"} in ${ad.location || "Weligama"}`
                : ad.title || "Advertisement";

            const isJob = ["job", "jobs"].includes((ad.category || "").toLowerCase());
            const amount = isJob ? ad.salary : ad.price;
            const priceLabel = amount ? ` - Rs. ${Number(amount).toLocaleString("en-US")}` : "";

            metaTitle = `${title}${priceLabel} | WeligamaAds`;

            const parts = [];
            if (ad.location) parts.push(`Location: ${ad.location}`);
            if (ad.category) parts.push(`Category: ${ad.category}`);
            if (ad.description) parts.push(String(ad.description).replace(/\s+/g, " ").trim());

            if (parts.length > 0) {
                metaDescription = parts.join(" • ").slice(0, 260);
            }

            const firstImg = ad.images?.[0] || ad.image || "";
            if (firstImg) {
                ogImage = optimizeWhatsAppImage(firstImg, fallbackImage);
            }
        }
    } catch (err) {
        console.error("Share OG lookup error:", err.message);
    }

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(metaTitle)}</title>
    <meta name="description" content="${escapeHtml(metaDescription)}" />

    <meta property="og:site_name" content="WeligamaAds" />
    <meta property="og:type" content="article" />
    <meta property="og:title" content="${escapeHtml(metaTitle)}" />
    <meta property="og:description" content="${escapeHtml(metaDescription)}" />
    <meta property="og:url" content="${escapeHtml(publicUrl)}" />
    <meta property="og:image" content="${escapeHtml(ogImage)}" />
    <meta property="og:image:secure_url" content="${escapeHtml(ogImage)}" />
    <meta property="og:image:width" content="800" />
    <meta property="og:image:height" content="600" />
    <meta property="og:image:alt" content="${escapeHtml(title)}" />

    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(metaTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(metaDescription)}" />
    <meta name="twitter:image" content="${escapeHtml(ogImage)}" />

    <link rel="canonical" href="${escapeHtml(publicUrl)}" />
    <meta name="robots" content="index, follow, max-image-preview:large" />
    <meta name="geo.region" content="LK-32" />
    <meta name="geo.placename" content="Weligama, Matara, Sri Lanka" />
</head>
<body>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(metaDescription)}</p>
    <p>View full listing on <a href="${escapeHtml(publicUrl)}">WeligamaAds</a>.</p>
    <script>window.location.replace(${safeJsonForScript(publicUrl)});</script>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300");
    return res.status(200).send(html);
};

export const renderSitemapXml = async (_req, res) => {
    const clientBase = (process.env.CLIENT_URL || "https://weligamaads.lk").replace(/\/+$/, "");
    const nowIso = new Date().toISOString();
    const urls = [
        { loc: `${clientBase}/`, changefreq: "hourly", priority: "1.0", lastmod: nowIso },
        { loc: `${clientBase}/ads`, changefreq: "hourly", priority: "0.95", lastmod: nowIso },
        { loc: `${clientBase}/post-ad`, changefreq: "monthly", priority: "0.8" },
        { loc: `${clientBase}/faq`, changefreq: "monthly", priority: "0.7" },
        { loc: `${clientBase}/contact`, changefreq: "monthly", priority: "0.6" },
        { loc: `${clientBase}/privacy`, changefreq: "yearly", priority: "0.4" },
    ];

    try {
        if (mongoose.connection.readyState === 1) {
            const [categories, locations, ads] = await Promise.all([
                Category.find({ status: "ACTIVE" }).select("slug updatedAt").lean(),
                LocationArea.find({ status: "ACTIVE" }).select("name updatedAt").limit(50).lean(),
                Ad.find({ status: { $in: PUBLIC_AD_STATUSES } })
                    .select("_id updatedAt publishedAt createdAt")
                    .sort({ publishedAt: -1, createdAt: -1 })
                    .limit(1000)
                    .lean(),
            ]);

            categories.forEach((c) => {
                if (c?.slug) {
                    urls.push({
                        loc: `${clientBase}/ads?category=${encodeURIComponent(c.slug)}`,
                        changefreq: "daily",
                        priority: "0.85",
                        lastmod: c.updatedAt,
                    });
                }
            });

            locations.forEach((loc) => {
                if (loc?.name) {
                    urls.push({
                        loc: `${clientBase}/ads?location=${encodeURIComponent(loc.name)}`,
                        changefreq: "daily",
                        priority: "0.8",
                        lastmod: loc.updatedAt,
                    });
                }
            });

            ads.forEach((ad) => {
                if (ad?._id) {
                    urls.push({
                        loc: `${clientBase}/ad/${encodeURIComponent(String(ad._id))}`,
                        changefreq: "weekly",
                        priority: "0.85",
                        lastmod: ad.updatedAt || ad.publishedAt || ad.createdAt,
                    });
                }
            });
        }
    } catch (err) {
        console.error("Sitemap generation warning:", err.message);
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
    .map(
        (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${escapeXml(new Date(u.lastmod).toISOString())}</lastmod>` : ""}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join("\n")}
</urlset>`;

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=900");
    return res.status(200).send(xml);
};

export const renderRobotsTxt = (_req, res) => {
    const clientBase = (process.env.CLIENT_URL || "https://weligamaads.lk").replace(/\/+$/, "");
    const txt = `User-agent: *\nAllow: /\nAllow: /ads\nAllow: /ad/\nAllow: /faq\nAllow: /contact\nAllow: /privacy\nAllow: /post-ad\nDisallow: /admin/\nDisallow: /profile\nDisallow: /my-ads\nDisallow: /edit-ad/\nDisallow: /login\nDisallow: /register\nDisallow: /forgot-password\nDisallow: /chat/\nDisallow: /api/\n\nSitemap: ${clientBase}/sitemap.xml\n`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).send(txt);
};
