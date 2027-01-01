import zlib from "node:zlib";

const MIN_COMPRESS_BYTES = 1024;
const COMPRESSIBLE_CONTENT_TYPE = /^(?:application\/(?:json|javascript|xml|ld\+json)|text\/|image\/svg\+xml)/i;

/**
 * Lightweight zero-dependency gzip/brotli response compression middleware.
 */
export function compressionMiddleware(req, res, next) {
    if (req.method === "HEAD") return next();

    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    const supportsBr = /\bbr\b/i.test(acceptEncoding);
    const supportsGzip = /\bgzip\b/i.test(acceptEncoding);

    if (!supportsBr && !supportsGzip) {
        return next();
    }

    const originalSend = res.send.bind(res);
    let handled = false;

    res.send = function compressedSend(body) {
        if (handled || res.headersSent) {
            return originalSend(body);
        }
        handled = true;

        if (
            body === undefined ||
            body === null ||
            res.statusCode === 204 ||
            res.statusCode === 304 ||
            res.getHeader("Content-Encoding") ||
            res.getHeader("Cache-Control")?.toString().includes("no-transform")
        ) {
            return originalSend(body);
        }

        let buf;
        if (Buffer.isBuffer(body)) {
            buf = body;
        } else if (typeof body === "string") {
            if (!res.getHeader("Content-Type")) {
                res.setHeader("Content-Type", "text/html; charset=utf-8");
            }
            buf = Buffer.from(body, "utf8");
        } else {
            return originalSend(body);
        }

        const contentType = String(res.getHeader("Content-Type") || "");
        if (buf.length < MIN_COMPRESS_BYTES || (contentType && !COMPRESSIBLE_CONTENT_TYPE.test(contentType))) {
            return originalSend(buf);
        }

        res.vary("Accept-Encoding");

        const finishUncompressed = () => originalSend(buf);

        if (supportsBr) {
            zlib.brotliCompress(
                buf,
                {
                    params: {
                        [zlib.constants.BROTLI_PARAM_QUALITY]: 4,
                    },
                },
                (err, compressed) => {
                    if (err || !compressed || compressed.length >= buf.length) {
                        return finishUncompressed();
                    }
                    if (!res.headersSent) {
                        res.setHeader("Content-Encoding", "br");
                        res.setHeader("Content-Length", String(compressed.length));
                    }
                    return res.end(compressed);
                }
            );
            return res;
        }

        zlib.gzip(buf, { level: 6 }, (err, compressed) => {
            if (err || !compressed || compressed.length >= buf.length) {
                return finishUncompressed();
            }
            if (!res.headersSent) {
                res.setHeader("Content-Encoding", "gzip");
                res.setHeader("Content-Length", String(compressed.length));
            }
            return res.end(compressed);
        });
        return res;
    };

    next();
}

export default compressionMiddleware;
