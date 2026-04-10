import express from "express";
import mongoose from "mongoose";
import cors from "cors";
import dotenv from "dotenv";

import authRoutes from "./routes/authRoutes.js";
import adRoutes from "./routes/adRoutes.js";
import path from "path";


dotenv.config();

const app = express();

// middleware
app.use(cors());
app.use(express.json());

// routes
app.use("/api/auth", authRoutes);
app.use("/api/ads", adRoutes);
app.use("/uploads", express.static(path.join(process.cwd(), "uploads")));


// DB
mongoose.connect(process.env.MONGO_URI)
    .then(() => console.log("✅ MongoDB Connected"))
    .catch(err => console.log(err));

// server
app.listen(5000, () => {
    console.log("🚀 Server running on port 5000");
});