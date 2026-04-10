import axios from "axios";


export const sendOtpSMS = async (phone, otp) => {
    try {
        // 🔥 FORMAT PHONE (Sri Lanka)
        let formattedPhone = phone.trim();

        if (formattedPhone.startsWith("0")) {
            formattedPhone = "94" + formattedPhone.slice(1);
        }

        // ✅ VALIDATION
        if (!/^94\d{9}$/.test(formattedPhone)) {
            throw new Error("Invalid phone format");
        }

        const payload = {
            user_id: process.env.NOTIFY_USER_ID,
            api_key: process.env.NOTIFY_API_KEY,
            sender_id: process.env.NOTIFY_SENDER_ID,
            to: formattedPhone,
            message: `Weligama Ads: Your OTP is ${otp}. Do not share it.`,
        };

        console.log("📤 Sending SMS:", payload);

        const response = await axios.post(
            "https://app.notify.lk/api/v1/send",
            payload
        );

        console.log("✅ SMS RESPONSE:", response.data);

        if (response.data.status !== "success") {
            throw new Error("Notify.lk failed");
        }

        return response.data;

    } catch (error) {
        console.error("❌ NOTIFY ERROR:", error.response?.data || error.message);
        throw new Error("SMS sending failed");
    }
};