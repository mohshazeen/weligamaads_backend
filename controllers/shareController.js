import mongoose from "mongoose";
import Ad from "../models/Ad.js";
import Category from "../models/Category.js";
import { getPublicCache, setPublicCache } from "../utils/publicCache.js";
import { PUBLIC_AD_STATUSES } from "../controllers/adController.js";
import {
    buildCanonicalAdPath,
    extractAdObjectId,
    normalizeCanonicalOrigin,
    slugifySeoSegment,
} from "../utils/seoSlug.js";

const escapeHtml = (str = "") =>
    String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

const escapeXml = (str = "") =>
    String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");

const safeJsonForScript = (val) =>
    JSON.stringify(val)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\//g, "\\u002f")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");

const safeJsonLd = (val) =>
    JSON.stringify(val)
        .replace(/</g, "\\u003c")
        .replace(/>/g, "\\u003e")
        .replace(/&/g, "\\u0026")
        .replace(/\u2028/g, "\\u2028")
        .replace(/\u2029/g, "\\u2029");

const optimizeWhatsAppImage = (rawUrl = "", fallbackUrl = "") => {
    if (!rawUrl || typeof rawUrl !== "string") return fallbackUrl;
    const clean = rawUrl.trim();
    if (!clean) return fallbackUrl;

    if (clean.includes("res.cloudinary.com") && clean.includes("/image/upload/")) {
        if (clean.includes("w_800") && (clean.includes("f_jpg") || clean.includes("f_jpeg"))) {
            return clean;
        }
        return clean
            .replace("/image/upload/", "/image/upload/w_800,h_600,c_fill,g_auto,q_80,f_jpg/")
            .replace(/\.(png|webp|avif|gif)$/i, ".jpg");
    }
    return clean;
};

export const renderAdSharePage = async (req, res) => {
    const rawParam = String(req.params.id || "").trim();
    const resolvedId = extractAdObjectId(rawParam);
    const clientBase = normalizeCanonicalOrigin(process.env.CLIENT_URL);
    const fallbackImage = `${clientBase}/favicon.png`;

    let fetchedAd = null;
    try {
        const ad = /^[a-zA-Z0-9_-]{1,64}$/.test(resolvedId) ? await Ad.findById(resolvedId).lean() : null;
        if (ad && PUBLIC_AD_STATUSES.includes(ad.status)) {
            fetchedAd = ad;
        }
    } catch (err) {
        console.error("Share OG lookup error:", err.message);
    }

    if (!fetchedAd) {
        const html404 = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Advertisement Not Found | WeligamaAds</title>
    <meta name="description" content="This listing is unavailable or no longer active on WeligamaAds." />
    <meta name="robots" content="noindex, nofollow" />
    <link rel="canonical" href="${escapeHtml(clientBase)}/ads" />
</head>
<body>
    <main>
        <h1>Advertisement Not Found</h1>
        <p>This listing may have been removed. <a href="${escapeHtml(clientBase)}/ads">Browse active ads on WeligamaAds</a>.</p>
    </main>
</body>
</html>`;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).send(html404);
    }

    const loc = String(fetchedAd.location || "Weligama").replace(/\s+/g, " ").trim();
    const baseDisplayTitle = fetchedAd.propertyType
        ? `${fetchedAd.propertyType} for ${fetchedAd.purpose === "rent" ? "Rent" : "Sale"}`
        : String(fetchedAd.title || "Advertisement").replace(/\s+/g, " ").trim();
    const title = fetchedAd.propertyType ? `${baseDisplayTitle} in ${loc}` : baseDisplayTitle;

    const isJob = ["job", "jobs"].includes((fetchedAd.category || "").toLowerCase());
    const isService = ["services", "digital-products-online-services"].includes(
        (fetchedAd.category || "").toLowerCase()
    );
    const amount = isJob ? fetchedAd.salary : fetchedAd.price;
    const numericAmount = Number(amount);
    const hasPrice =
        amount !== undefined && amount !== null && amount !== "" && Number.isFinite(numericAmount) && numericAmount > 0;
    const formattedPrice = hasPrice ? `Rs. ${numericAmount.toLocaleString("en-US")}` : "";
    const metaTitle = `${baseDisplayTitle} - ${loc} | WeligamaAds`;

    const locSlug = slugifySeoSegment(loc) || "weligama";
    const catSlug = slugifySeoSegment(fetchedAd.category || "");
    const categoryHref = catSlug ? `${clientBase}/ads/${locSlug}/${catSlug}` : `${clientBase}/ads`;
    const publicUrl = `${clientBase}${buildCanonicalAdPath(fetchedAd)}`;

    const metaKeywords = [
        title,
        `${title} ${loc}`,
        fetchedAd.subCategory ? `${fetchedAd.subCategory} in ${loc}` : "",
        fetchedAd.category ? `${fetchedAd.category} in ${loc}` : "",
        loc,
        "WeligamaAds",
    ]
        .filter(Boolean)
        .join(", ");

    const parts = [];
    if (fetchedAd.location) parts.push(`Location: ${fetchedAd.location}`);
    if (fetchedAd.category) parts.push(`Category: ${fetchedAd.category}`);
    if (fetchedAd.subCategory) parts.push(fetchedAd.subCategory);
    if (fetchedAd.description) parts.push(String(fetchedAd.description).replace(/\s+/g, " ").trim());
    const metaDescription = parts.length > 0 ? parts.join(" • ").slice(0, 260) : `${title} in ${loc} on WeligamaAds.`;

    const firstImg = fetchedAd.images?.[0] || fetchedAd.image || "";
    const ogImage = firstImg ? optimizeWhatsAppImage(firstImg, fallbackImage) : fallbackImage;

    const shareSchemas = [
        {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
                { "@type": "ListItem", position: 1, name: "Home", item: `${clientBase}/` },
                { "@type": "ListItem", position: 2, name: fetchedAd.category || "Ads", item: categoryHref },
                { "@type": "ListItem", position: 3, name: title, item: publicUrl },
            ],
        },
    ];

    if (isJob) {
        shareSchemas.push({
            "@context": "https://schema.org",
            "@type": "JobPosting",
            title,
            description: metaDescription,
            datePosted: fetchedAd.publishedAt || fetchedAd.createdAt || new Date().toISOString(),
            hiringOrganization: {
                "@type": "Organization",
                name: fetchedAd.businessName || fetchedAd.companyName || "WeligamaAds Advertiser",
            },
            jobLocation: {
                "@type": "Place",
                address: {
                    "@type": "PostalAddress",
                    addressLocality: loc,
                    addressRegion: "Southern Province",
                    addressCountry: "LK",
                },
            },
            ...(hasPrice
                ? {
                      baseSalary: {
                          "@type": "MonetaryAmount",
                          currency: "LKR",
                          value: { "@type": "QuantitativeValue", value: numericAmount, unitText: "MONTH" },
                      },
                  }
                : {}),
        });
    } else if (isService) {
        shareSchemas.push({
            "@context": "https://schema.org",
            "@type": "Service",
            name: title,
            serviceType: fetchedAd.subCategory || fetchedAd.category || "Local Service",
            description: metaDescription,
            url: publicUrl,
            image: [ogImage],
            areaServed: { "@type": "Place", name: `${loc}, Matara, Sri Lanka` },
        });
    } else {
        shareSchemas.push({
            "@context": "https://schema.org",
            "@type": "Product",
            name: title,
            description: metaDescription,
            category: fetchedAd.subCategory ? `${fetchedAd.category || "Classifieds"} > ${fetchedAd.subCategory}` : fetchedAd.category || "Classifieds",
            url: publicUrl,
            image: [ogImage],
            areaServed: { "@type": "Place", name: `${loc}, Matara, Sri Lanka` },
            ...(hasPrice
                ? {
                      offers: {
                          "@type": "Offer",
                          url: publicUrl,
                          priceCurrency: "LKR",
                          price: numericAmount,
                          availability: "https://schema.org/InStock",
                      },
                  }
                : {}),
        });
    }

    const schemaTags = shareSchemas
        .map((s) => `<script type="application/ld+json">${safeJsonLd(s)}</script>`)
        .join("\n    ");

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(metaTitle)}</title>
    <meta name="description" content="${escapeHtml(metaDescription)}" />
    <meta name="keywords" content="${escapeHtml(metaKeywords)}" />

    <meta property="og:site_name" content="WeligamaAds" />
    <meta property="og:type" content="article" />
    <meta property="og:title" content="${escapeHtml(metaTitle)}" />
    <meta property="og:description" content="${escapeHtml(metaDescription)}" />
    <meta property="og:url" content="${escapeHtml(publicUrl)}" />
    <meta property="og:image" content="${escapeHtml(ogImage)}" />
    <meta property="og:image:secure_url" content="${escapeHtml(ogImage)}" />
    <meta property="og:image:width" content="800" />
    <meta property="og:image:height" content="600" />
    <meta property="og:image:alt" content="${escapeHtml(`${title} in ${loc}`)}" />

    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(metaTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(metaDescription)}" />
    <meta name="twitter:image" content="${escapeHtml(ogImage)}" />

    <link rel="canonical" href="${escapeHtml(publicUrl)}" />
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
    <meta name="geo.region" content="LK-32" />
    <meta name="geo.placename" content="${escapeHtml(`${loc}, Matara, Sri Lanka`)}" />
    ${schemaTags}
</head>
<body>
    <main>
        <h1>${escapeHtml(title)}</h1>
        <p>${escapeHtml(metaDescription)}</p>
        ${formattedPrice ? `<p>Price: ${escapeHtml(formattedPrice)}</p>` : ""}
        <p>View full listing on <a href="${escapeHtml(publicUrl)}">WeligamaAds</a>.</p>
    </main>
    <script>window.location.replace(${safeJsonForScript(publicUrl)});</script>
</body>
</html>`;

    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300");
    return res.status(200).send(html);
};

export const renderSitemapXml = async (_req, res) => {
    const clientBase = normalizeCanonicalOrigin(process.env.CLIENT_URL);
    const cacheKey = `sitemap:xml:${clientBase}`;
    const cachedXml = getPublicCache(cacheKey);
    if (cachedXml) {
        res.setHeader("Content-Type", "application/xml; charset=utf-8");
        res.setHeader("Cache-Control", "public, max-age=300, s-maxage=900, stale-while-revalidate=3600");
        return res.status(200).send(cachedXml);
    }

    const nowIso = new Date().toISOString();
    const seen = new Set();
    const urls = [];
    const addUrl = (entry) => {
        if (!entry?.loc || seen.has(entry.loc)) return;
        seen.add(entry.loc);
        urls.push(entry);
    };

    [
        { loc: `${clientBase}/`, changefreq: "hourly", priority: "1.0", lastmod: nowIso },
        { loc: `${clientBase}/ads`, changefreq: "hourly", priority: "0.95", lastmod: nowIso },
        { loc: `${clientBase}/faq`, changefreq: "monthly", priority: "0.7" },
        { loc: `${clientBase}/contact`, changefreq: "monthly", priority: "0.6" },
        { loc: `${clientBase}/privacy`, changefreq: "yearly", priority: "0.4" },
    ].forEach(addUrl);

    try {
        if (mongoose.connection.readyState === 1) {
            const [categories, ads] = await Promise.all([
                Category.find({ status: "ACTIVE" }).select("slug updatedAt").lean(),
                Ad.find({ status: { $in: PUBLIC_AD_STATUSES } })
                    .select("_id title propertyType purpose location category subCategory updatedAt publishedAt createdAt")
                    .sort({ publishedAt: -1, createdAt: -1 })
                    .limit(10000)
                    .lean(),
            ]);

            categories.forEach((c) => {
                if (c?.slug) {
                    addUrl({
                        loc: `${clientBase}/ads/weligama/${encodeURIComponent(c.slug)}`,
                        changefreq: "daily",
                        priority: "0.9",
                        lastmod: c.updatedAt,
                    });
                }
            });

            const populatedSubPairs = new Set();
            const populatedLocations = new Set();

            ads.forEach((ad) => {
                if (!ad?._id) return;
                addUrl({
                    loc: `${clientBase}${buildCanonicalAdPath(ad)}`,
                    changefreq: "weekly",
                    priority: "0.85",
                    lastmod: ad.updatedAt || ad.publishedAt || ad.createdAt,
                });

                const catSlug = slugifySeoSegment(ad.category || "");
                const subSlug = slugifySeoSegment(ad.subCategory || "");
                const locSlug = slugifySeoSegment(ad.location || "");
                if (catSlug && subSlug) populatedSubPairs.add(`${catSlug}/${subSlug}`);
                if (locSlug) populatedLocations.add(locSlug);
            });

            populatedSubPairs.forEach((pair) => {
                addUrl({
                    loc: `${clientBase}/ads/weligama/${pair}`,
                    changefreq: "daily",
                    priority: "0.8",
                });
            });

            populatedLocations.forEach((locSlug) => {
                addUrl({
                    loc: `${clientBase}/ads/location/${locSlug}`,
                    changefreq: "daily",
                    priority: "0.8",
                });
            });
        }
    } catch (err) {
        console.error("Sitemap generation warning:", err.message);
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
    .slice(0, 45000)
    .map(
        (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${escapeXml(new Date(u.lastmod).toISOString())}</lastmod>` : ""}
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join("\n")}
</urlset>`;

    if (mongoose.connection.readyState === 1) {
        setPublicCache(cacheKey, xml, 300_000);
    }

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=900, stale-while-revalidate=3600");
    return res.status(200).send(xml);
};

export const renderRobotsTxt = (_req, res) => {
    const clientBase = normalizeCanonicalOrigin(process.env.CLIENT_URL);
    const txt = `User-agent: *\nAllow: /\nAllow: /ads\nAllow: /ads/\nAllow: /ad/\nAllow: /user/\nAllow: /faq\nAllow: /contact\nAllow: /privacy\nAllow: /sitemap.xml\n\nDisallow: /admin\nDisallow: /admin/\nDisallow: /post-ad\nDisallow: /profile\nDisallow: /my-ads\nDisallow: /edit-ad/\nDisallow: /saved\nDisallow: /favorites\nDisallow: /login\nDisallow: /register\nDisallow: /forgot-password\nDisallow: /chat/\nDisallow: /api/\n\nSitemap: ${clientBase}/sitemap.xml\n`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).send(txt);
};
