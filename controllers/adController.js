import Ad from "../models/Ad.js";
import cloudinary from "../config/cloudinary.js";
import fs from "fs";

// CREATE AD
// CREATE AD

export const createAd = async (req, res) => {
    try {
        console.log("USER:", req.user);
        console.log("FILES:", req.files);
        console.log("BODY:", req.body);

        if (!req.user) {
            return res.status(401).json({
                message: "User not authenticated"
            });
        }
        const minDelay = 10 * 60 * 1000;     // 10 mins
        const maxDelay = 120 * 60 * 1000;    // 2 hours

        const randomDelay = Math.floor(Math.random() * (maxDelay - minDelay)) + minDelay;

        let imagePaths = [];

        if (req.files && req.files.length > 0) {

            const uploadPromises = req.files.map(async (file) => {
                try {
                    console.log("Uploading:", file.path);

                    const result = await cloudinary.uploader.upload(file.path, {
                        folder: "weligama_ads",
                    });

                    return result;
                } catch (err) {
                    console.error("Cloudinary error:", err);
                    throw err;
                }
            });

            const results = await Promise.all(uploadPromises);



            imagePaths = results.map(r => r.secure_url);

            // 🧹 delete local temp files
            req.files.forEach(file => {
                try {
                    if (fs.existsSync(file.path)) {
                        fs.unlinkSync(file.path);
                    }
                } catch (err) {
                    console.error("File delete error:", err);
                }
            });
        }

        if (Array.isArray(req.body.category)) {
            req.body.category = req.body.category[0];
        }

        const safeLower = (val) =>
            typeof val === "string" ? val.toLowerCase().trim() : undefined;

        const ad = await Ad.create({
            title: req.body.title,
            price: req.body.price,
            description: req.body.description,
            location: req.body.location,

            category: req.body.category,

            brand: req.body.brand,
            condition: req.body.condition,
            warranty: req.body.warranty,

            model: req.body.model,
            year: req.body.year,
            mileage: req.body.mileage,
            engine: req.body.engine,
            type: safeLower(req.body.type),

            petType: req.body.petType,
            gender: req.body.gender,
            breed: req.body.breed,
            age: req.body.age,
            healthCondition: req.body.healthCondition,
            vaccinated: req.body.vaccinated,
            trained: req.body.trained,

            companyName: req.body.companyName,
            jobType: req.body.jobType,
            salary: req.body.salary && req.body.salary !== ""
                ? Number(req.body.salary)
                : null,
            whatsappNumber: req.body.whatsappNumber,

            propertyType: safeLower(req.body.propertyType),
            purpose: req.body.purpose,
            landSize: req.body.landSize,
            houseSize: req.body.houseSize,
            bedrooms: req.body.bedrooms,
            bathrooms: req.body.bathrooms,
            shopSize: req.body.shopSize,
            parking: req.body.parking,

            user: req.user.id,
            contactNumber: req.user.phone,

            negotiable: req.body.negotiable === "true" || req.body.negotiable === true,

            images: imagePaths,
            image: imagePaths[0] || null,

            status: "pending",
            // between 5 mins and 120 mins

            publishAt: new Date(Date.now() + randomDelay)
        });

        res.status(201).json({
            message: "Your ad is under review. It will take 1–3 hours to approve.",
            ad
        });

    } catch (error) {
        console.error("CREATE AD ERROR:", error); // 🔥 ADD THIS
        res.status(500).json({ message: error.message });
    }
};

// GET ALL ADS
export const getAds = async (req, res) => {
    try {
        const search = req.query.search || "";
        const searchText = search.toLowerCase().trim();

        let filter = { status: "approved" };

        if (searchText) {
            filter.$or = [
                { title: { $regex: searchText, $options: "i" } },
                { brand: { $regex: searchText, $options: "i" } },
                { location: { $regex: searchText, $options: "i" } },

                // 🔥 VEHICLE TYPE
                { type: { $regex: `^${searchText}`, $options: "i" } },

                // 🔥 PROPERTY TYPE
                { propertyType: { $regex: `^${searchText}`, $options: "i" } },
            ];
        }

        const ads = await Ad.find(filter)
            .populate("user", "firstName lastName phone");

        res.json(ads);

    } catch (error) {
        console.error("GET ADS ERROR:", error);
        res.status(500).json({ message: "Server error" });
    }
};

// GET SINGLE AD
export const getAdById = async (req, res) => {
    const ad = await Ad.findById(req.params.id)
        .populate("user", "firstName lastName phone")
    res.json(ad);
};

// DELETE AD
export const deleteAd = async (req, res) => {
    const ad = await Ad.findById(req.params.id);

    if (!ad) return res.status(404).json({ message: "Ad not found" });

    if (ad.user.toString() !== req.user.id.toString()) {
        return res.status(401).json({ message: "Not authorized" });
    }

    await ad.deleteOne();
    res.json({ message: "Ad deleted" });
};

export const getMyAds = async (req, res) => {
    try {
        const ads = await Ad.find({ user: req.user.id })
            .populate("user", "firstName lastName");

        res.json(ads); // ✅ MUST BE ARRAY

    } catch (error) {
        console.error("GET MY ADS ERROR:", error);

        res.status(500).json({
            message: "Server error"
        });
    }
};

export const updateAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id)
            .populate("user", "firstName lastName phone")

        if (!ad) {
            return res.status(404).json({ message: "Ad not found" });
        }

        if (ad.user._id.toString() !== req.user.id.toString()) {
            return res.status(401).json({ message: "Not authorized" });
        }

        // 🔥 START FROM DB IMAGES
        let images = Array.isArray(ad.images) ? [...ad.images] : [];

        // 🗑️ REMOVE selected images
        // 🗑️ REMOVE selected images
        if (req.body.removeImages) {
            const removeList = Array.isArray(req.body.removeImages)
                ? req.body.removeImages
                : [req.body.removeImages];

            images = images.filter(img =>
                !removeList.some(removeImg =>
                    removeImg.includes(img) || img.includes(removeImg)
                )
            );
        }


        // ➕ ADD new images
        if (req.files?.length > 0) {
            const newImages = req.files.map(file => file.path);
            images = [...images, ...newImages];
        }

        // 🔥 UPDATE FIELDS
        ad.title = req.body.title;
        ad.price = req.body.price;
        ad.condition = req.body.condition;
        ad.type = req.body.type;
        ad.brand = req.body.brand;
        ad.model = req.body.model;
        ad.year = req.body.year;
        ad.mileage = req.body.mileage;
        ad.engine = req.body.engine;
        ad.description = req.body.description;
        ad.location = req.body.location;
        ad.warranty = req.body.warranty;
        // 🔥 PETS
        ad.petType = req.body.petType;
        ad.gender = req.body.gender;
        ad.breed = req.body.breed;
        ad.age = req.body.age;
        ad.healthCondition = req.body.healthCondition;
        ad.vaccinated = req.body.vaccinated;
        ad.trained = req.body.trained;


        // 🔥 PROPERTY
        ad.propertyType = req.body.propertyType;
        ad.landSize = req.body.landSize;
        ad.houseSize = req.body.houseSize;
        ad.bedrooms = req.body.bedrooms;
        ad.bathrooms = req.body.bathrooms;
        ad.shopSize = req.body.shopSize;
        ad.parking = req.body.parking;
        ad.purpose = req.body.purpose;

        ad.companyName = req.body.companyName;
        ad.jobType = req.body.jobType;
        ad.salary = req.body.salary && req.body.salary !== ""
            ? Number(req.body.salary)
            : null;
        ad.whatsappNumber = req.body.whatsappNumber;

        ad.images = images;
        ad.image = images[0] || null; // 🔥 IMPORTANT

        await ad.save();

        res.json(ad);

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const getAdsByUser = async (req, res) => {
    try {
        const ads = await Ad.find({
            user: req.params.userId,
            status: "approved" // only public ads
        });

        res.json(ads);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};
