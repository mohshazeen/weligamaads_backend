export const DEFAULT_CANONICAL_ORIGIN = "https://www.weligamaads.lk";

export function normalizeCanonicalOrigin(rawOrigin = "") {
    const cleaned = String(rawOrigin || "").trim().replace(/\/+$/, "");
    if (!cleaned || /^https?:\/\/weligamaads\.lk$/i.test(cleaned)) {
        return DEFAULT_CANONICAL_ORIGIN;
    }
    return cleaned;
}

export function slugifySeoSegment(value = "", maxLength = 68) {
    const normalized = String(value || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

    if (!normalized) return "";
    if (normalized.length <= maxLength) return normalized;
    const trimmed = normalized.slice(0, maxLength);
    const lastDash = trimmed.lastIndexOf("-");
    return (lastDash > Math.floor(maxLength * 0.5) ? trimmed.slice(0, lastDash) : trimmed).replace(
        /-+$/g,
        ""
    );
}

export function extractAdObjectId(rawParam = "") {
    const decoded = decodeURIComponent(String(rawParam || "").trim());
    if (!decoded) return "";
    const suffixMatch = decoded.match(/(?:^|-)([0-9a-fA-F]{24})$/);
    if (suffixMatch) return suffixMatch[1];
    return decoded;
}

export function buildCanonicalAdPath(ad) {
    if (!ad) return "/ads";
    const id = String(ad._id || ad.id || "").trim();
    if (!id) return "/ads";
    const rawTitle = ad.propertyType
        ? `${ad.propertyType} for ${ad.purpose === "rent" ? "Rent" : "Sale"}`
        : ad.title || "";
    const slug = slugifySeoSegment([rawTitle, ad.location || ""].filter(Boolean).join(" "), 68);
    return slug ? `/ad/${slug}-${id}` : `/ad/${id}`;
}
