import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";
import path from "path";
import startAutoPublishAds from "./utils/autoPublishAds.js";
import authRoutes from "./routes/authRoutes.js";
import adRoutes from "./routes/adRoutes.js";
import Ad from "./models/Ad.js";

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

app.get("/ad/:id", async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);

        if (!ad) {
            return res.status(404).send("Ad not found");
        }

        const image =
            ad.images?.length > 0
                ? ad.images[0]
                : "https://www.weligamaads.lk/default.jpg";

        res.send(`
<!DOCTYPE html>
<html>
<head>

<title>${ad.title}</title>

<meta property="og:title"
content="${ad.title}" />

<meta property="og:description"
content="${ad.description || "Check this listing on Weligama Ads"}" />

<meta property="og:image"
content="${image}" />

<meta property="og:image:secure_url"
content="${image}" />

<meta property="og:image:type"
content="image/jpeg" />

<meta property="og:image:width"
content="1200" />

<meta property="og:image:height"
content="630" />

<meta property="og:url"
content="https://www.weligamaads.lk/ad/${ad._id}" />

<meta property="og:type"
content="article" />

<meta name="twitter:card"
content="summary_large_image" />

<meta http-equiv="refresh"
content="0; url=https://www.weligamaads.lk/ad/${ad._id}" />

</head>
<body></body>
</html>
`);
    } catch (err) {
        console.error(err);
        res.status(500).send("Server error");
    }
});



startAutoPublishAds();
// 🔥 SERVER
const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
    console.log(`🚀 Server running on port ${PORT}`);
});