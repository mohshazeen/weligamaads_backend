import Ad from "../models/Ad.js";

// CREATE AD
// CREATE AD
export const createAd = async (req, res) => {
    try {
        // 🔥 MULTIPLE IMAGES SUPPORT
        let imagePaths = [];

        if (req.files && req.files.length > 0) {
            imagePaths = req.files.map(
                (file) => `uploads/${file.filename}`
            );
        }

        const ad = await Ad.create({
            ...req.body,
            user: req.user.id,

            // ✅ auto user contact
            contactNumber: req.user.contactNumber,

            // 🔥 NEW FIELD
            images: imagePaths,

            // ✅ fallback for old system (optional)
            image: imagePaths[0] || null,
        });

        res.status(201).json(ad);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// GET ALL ADS
export const getAds = async (req, res) => {
    const ads = await Ad.find().populate("user", "name");
    res.json(ads);
};

// GET SINGLE AD
export const getAdById = async (req, res) => {
    const ad = await Ad.findById(req.params.id).populate("user", "name email");
    res.json(ad);
};

// DELETE AD
export const deleteAd = async (req, res) => {
    const ad = await Ad.findById(req.params.id);

    if (!ad) return res.status(404).json({ message: "Ad not found" });

    if (ad.user.toString() !== req.user.id) {
        return res.status(401).json({ message: "Not authorized" });
    }

    await ad.deleteOne();
    res.json({ message: "Ad deleted" });
};

export const getMyAds = async (req, res) => {
    try {
        const ads = await Ad.find({ user: req.user.id });
        res.json(ads);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

export const updateAd = async (req, res) => {
    try {
        const ad = await Ad.findById(req.params.id);

        if (!ad) {
            return res.status(404).json({ message: "Ad not found" });
        }

        // 🔒 AUTH CHECK
        if (ad.user.toString() !== req.user.id) {
            return res.status(401).json({ message: "Not authorized" });
        }

        // 🔥 EXISTING IMAGES FROM FRONTEND
        const existingImages = JSON.parse(req.body.existingImages || "[]");

        let images = [...existingImages];

        // 🔥 NEW UPLOADED IMAGES
        if (req.files && req.files.length > 0) {
            const newImages = req.files.map(file => `uploads/${file.filename}`);
            images = [...images, ...newImages];
        }

        // 🔥 UPDATE FIELDS
        const updateData = {
            title: req.body.title,
            price: req.body.price,
            condition: req.body.condition,
            type: req.body.type,
            brand: req.body.brand,
            model: req.body.model,
            year: req.body.year,
            mileage: req.body.mileage,
            engine: req.body.engine,
            description: req.body.description,
            location: req.body.location,
            images: images, // ✅ ONLY THIS controls images
        };

        const updatedAd = await Ad.findByIdAndUpdate(
            req.params.id,
            updateData,
            { new: true }
        );

        res.json(updatedAd);

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};
