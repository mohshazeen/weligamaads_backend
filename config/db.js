import dns from "dns";
import mongoose from "mongoose";

let pendingConnect = null;

const MONGO_OPTIONS = {
    family: 4,
    serverSelectionTimeoutMS: 10000,
    socketTimeoutMS: 45000,
    heartbeatFrequencyMS: 10000,
    maxPoolSize: 10,
};

const ensureReliableSrvDns = () => {
    try {
        if (
            String(process.env.MONGO_URI || "").startsWith("mongodb+srv://") &&
            dns.getServers().every((s) => s === "127.0.0.1" || s === "::1")
        ) {
            dns.setServers(["8.8.8.8", "1.1.1.1"]);
        }
    } catch {
        // Non-fatal
    }
};

const connectDB = async () => {
    if (!process.env.MONGO_URI) {
        console.warn("[DB] MONGO_URI not configured");
        return false;
    }

    if (mongoose.connection.readyState === 1) {
        return true;
    }

    ensureReliableSrvDns();

    if (!pendingConnect) {
        pendingConnect = mongoose
            .connect(process.env.MONGO_URI, MONGO_OPTIONS)
            .then(() => {
                console.log("[DB] MongoDB Connected");
                return true;
            })
            .catch(async (err) => {
                if (String(err?.message || "").includes("ECONNREFUSED") && String(err?.message || "").includes("querySrv")) {
                    dns.setServers(["8.8.8.8", "1.1.1.1"]);
                    await mongoose.connect(process.env.MONGO_URI, MONGO_OPTIONS);
                    console.log("[DB] MongoDB Connected (DNS fallback)");
                    return true;
                }
                throw err;
            })
            .finally(() => {
                pendingConnect = null;
            });
    }

    return pendingConnect;
};

export default connectDB;
