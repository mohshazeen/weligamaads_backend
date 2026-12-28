import Notification from "../models/Notification.js";
import ContactMessage from "../models/ContactMessage.js";
import ChatMessage from "../models/ChatMessage.js";
import User from "../models/User.js";

export const getMyNotifications = async (req, res) => {
    try {
        const notifications = await Notification.find({ user: req.user._id || req.user.id })
            .populate("ad", "title status images")
            .sort({ createdAt: -1 })
            .limit(40)
            .lean();

        const unreadCount = notifications.filter((n) => !n.read).length;

        res.json({
            success: true,
            notifications,
            unreadCount,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to load notifications" });
    }
};

export const markNotificationRead = async (req, res) => {
    try {
        await Notification.findOneAndUpdate(
            { _id: req.params.id, user: req.user._id || req.user.id },
            { $set: { read: true } }
        );
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to mark notification read" });
    }
};

export const markAllNotificationsRead = async (req, res) => {
    try {
        await Notification.updateMany(
            { user: req.user._id || req.user.id, read: false },
            { $set: { read: true } }
        );
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to update notifications" });
    }
};

export const submitContactMessage = async (req, res) => {
    try {
        const name = String(req.body?.name || "").trim();
        const email = String(req.body?.email || "").trim().toLowerCase();
        const subject = String(req.body?.subject || "General Inquiry").trim();
        const message = String(req.body?.message || "").trim();

        if (!name || !email || !message) {
            return res.status(400).json({
                success: false,
                message: "Name, email, and message are required.",
            });
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            return res.status(400).json({
                success: false,
                message: "Please provide a valid email address.",
            });
        }

        if (name.length > 120 || subject.length > 180 || message.length > 3000) {
            return res.status(400).json({
                success: false,
                message: "Contact message exceeds allowed field length.",
            });
        }

        const saved = await ContactMessage.create({
            name,
            email,
            subject: subject || "General Inquiry",
            message,
        });

        res.status(201).json({
            success: true,
            message: "Your message has been delivered. Our WeligamaAds team will get back to you soon.",
            data: saved,
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Failed to submit message." });
    }
};

export const getChatThread = async (req, res) => {
    try {
        const currentUserId = req.user._id || req.user.id;
        const peerId = req.params.userId;
        if (!/^[a-fA-F0-9]{24}$/.test(String(peerId || ""))) {
            return res.status(400).json({ success: false, message: "Invalid recipient ID" });
        }

        const messages = await ChatMessage.find({
            $or: [
                { sender: currentUserId, recipient: peerId },
                { sender: peerId, recipient: currentUserId },
            ],
        })
            .sort({ createdAt: 1 })
            .limit(100)
            .lean();

        res.json({ success: true, messages });
    } catch {
        res.status(500).json({ success: false, message: "Unable to load messages" });
    }
};

export const sendChatMessage = async (req, res) => {
    try {
        const currentUserId = req.user._id || req.user.id;
        const peerId = req.params.userId;
        const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";

        if (!/^[a-fA-F0-9]{24}$/.test(String(peerId || ""))) {
            return res.status(400).json({ success: false, message: "Invalid recipient ID" });
        }
        if (String(currentUserId) === String(peerId)) {
            return res.status(400).json({ success: false, message: "Cannot send message to yourself" });
        }
        if (!text || text.length > 1000) {
            return res.status(400).json({ success: false, message: "Message must be between 1 and 1000 characters" });
        }

        const recipient = await User.findById(peerId).select("_id status");
        if (!recipient || recipient.status === "SUSPENDED") {
            return res.status(404).json({ success: false, message: "Recipient not available" });
        }

        const created = await ChatMessage.create({
            sender: currentUserId,
            recipient: peerId,
            ad: /^[a-fA-F0-9]{24}$/.test(String(req.body?.adId || "")) ? req.body.adId : null,
            text,
        });

        await Notification.create({
            user: peerId,
            ad: created.ad,
            type: "GENERAL",
            title: "New Marketplace Message",
            message: text.slice(0, 140),
        }).catch(() => {});

        res.status(201).json({ success: true, message: created });
    } catch {
        res.status(500).json({ success: false, message: "Unable to send message" });
    }
};
