import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import startAutoPublishAds from "./utils/autoPublishAds.js";
import authRoutes from "./routes/authRoutes.js";
import adRoutes from "./routes/adRoutes.js";

dotenv.config();

const app = express();

// 🔥 CORS FIX (IMPORTANT)
app.use(cors({
    origin: function (origin, callback) {
        const allowedOrigins = [
            "http://localhost:5173",
            "https://weligamaads.vercel.app",
            "https://weligamaads.lk",
            "https://www.weligamaads.lk" // 🔥 IMPORTANT
        ];

        // allow requests with no origin (like Postman)
        if (!origin) return callback(null, true);

        if (allowedOrigins.includes(origin)) {
            callback(null, true);
        } else {
            console.log("❌ CORS BLOCKED:", origin);
            callback(new Error("Not allowed by CORS"));
        }
    },
    credentials: true
}));

// 🔥 HANDLE PREFLIGHT REQUESTS
app.options("*", cors());

// 🔥 BODY PARSER
app.use(express.json());

// 🔥 STATIC FILES (IMAGES)
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));

// 🔥 ROUTES
app.use("/api/auth", authRoutes);
app.use("/api/ads", adRoutes);

// 🔥 DB CONNECTION
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log("✅ MongoDB Connected"))
    .catch(err => console.log("❌ DB ERROR:", err));

// 🔥 ROOT ROUTE (OPTIONAL)
app.get("/", (req, res) => {
    res.send("🚀 API is running...");
});
startAutoPublishAds();
// 🔥 SERVER
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
});