const buckets = new Map();

/**
 * Lightweight in-memory rate limiter for auth, OTP, contact, and report endpoints.
 * Skips enforcement in NODE_ENV==="test" unless req.headers["x-enable-rate-limit"] === "true".
 */
export const createRateLimiter = ({
    windowMs = 15 * 60 * 1000,
    max = 30,
    keyPrefix = "rl",
    message = "Too many requests. Please try again later.",
} = {}) => {
    return (req, res, next) => {
        if (process.env.NODE_ENV === "test" && req.headers["x-enable-rate-limit"] !== "true") {
            return next();
        }

        const forwarded = req.headers["x-forwarded-for"];
        const clientIp =
            (typeof forwarded === "string" ? forwarded.split(",")[0].trim() : "") ||
            req.ip ||
            req.socket?.remoteAddress ||
            "unknown";

        const key = `${keyPrefix}:${clientIp}`;
        const now = Date.now();
        const entry = buckets.get(key);

        if (!entry || entry.resetAt <= now) {
            buckets.set(key, { count: 1, resetAt: now + windowMs });
            res.setHeader("X-RateLimit-Limit", String(max));
            res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - 1)));
            return next();
        }

        entry.count += 1;
        const remaining = Math.max(0, max - entry.count);
        res.setHeader("X-RateLimit-Limit", String(max));
        res.setHeader("X-RateLimit-Remaining", String(remaining));

        if (entry.count > max) {
            const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
            res.setHeader("Retry-After", String(retryAfter));
            return res.status(429).json({
                success: false,
                message,
            });
        }

        return next();
    };
};

// Periodically prune expired buckets to prevent unbounded memory growth
const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets.entries()) {
        if (entry.resetAt <= now) {
            buckets.delete(key);
        }
    }
}, 5 * 60 * 1000);
cleanupTimer.unref?.();

export default createRateLimiter;
