import { sendNotifySMS } from "./smsService.js";

export const sendOtpSMS = async (phone, otp) => {
    try {
        return await sendNotifySMS(
            phone,
            `Weligama Ads: Your OTP is ${otp}. Do not share it.`
        );
    } catch (error) {
        console.error("[OTP] NOTIFY ERROR:", error.response?.data || error.message);
        throw new Error("SMS sending failed");
    }
};
