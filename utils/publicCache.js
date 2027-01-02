const cacheStore = new Map();
const MAX_CACHE_ENTRIES = 250;

export function isPublicCacheEnabled() {
    return process.env.NODE_ENV !== "test" || process.env.ENABLE_PUBLIC_CACHE === "true";
}

export function getPublicCache(key) {
    if (!isPublicCacheEnabled()) return null;
    const entry = cacheStore.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
        cacheStore.delete(key);
        return null;
    }
    return entry.value;
}

export function setPublicCache(key, value, ttlMs = 30_000) {
    if (!isPublicCacheEnabled()) return;
    if (cacheStore.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = cacheStore.keys().next().value;
        if (oldestKey !== undefined) {
            cacheStore.delete(oldestKey);
        }
    }
    cacheStore.set(key, {
        value,
        expiresAt: Date.now() + Math.max(1000, ttlMs),
    });
}

export function invalidatePublicCache(scopes = ["all"]) {
    const scopeList = Array.isArray(scopes) ? scopes : [scopes];
    if (scopeList.includes("all")) {
        cacheStore.clear();
        return;
    }

    const prefixes = new Set(["bootstrap:", "sitemap:"]);
    for (const scope of scopeList) {
        prefixes.add(`${scope}:`);
    }
    if (scopeList.includes("ads")) {
        // Public category counts depend on ad statuses
        prefixes.add("categories:");
    }

    for (const key of cacheStore.keys()) {
        for (const prefix of prefixes) {
            if (key.startsWith(prefix)) {
                cacheStore.delete(key);
                break;
            }
        }
    }
}

export function clearAllPublicCache() {
    cacheStore.clear();
}
