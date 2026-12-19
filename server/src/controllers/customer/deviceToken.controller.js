import DeviceToken from "../../models/customer/deviceToken.model.js";

export const registerDevice = async (req, res, next) => {
  try {
    const { token, platform = "android" } = req.body || {};
    if (typeof token !== "string" || !token.trim() || token.length > 4096) {
      return res.status(400).json({ message: "Token is required" });
    }
    const trimmedToken = token.trim();

    const customerId = req.customerProfile?._id;
    if (!customerId) return res.status(401).json({ message: "Customer profile not found" });

    const device = await DeviceToken.findOneAndUpdate(
      { token: trimmedToken },
      {
        customer: customerId,
        platform: platform === "ios" ? "ios" : "android",
        lastSeenAt: new Date(),
      },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true }
    );

    res
      .status(200)
      .json({ success: true, deviceToken: { _id: device._id, platform: device.platform } });
  } catch (e) {
    next(e);
  }
};

export const unregisterDevice = async (req, res, next) => {
  try {
    const { token } = req.body || {};
    if (typeof token !== "string" || !token.trim() || token.length > 4096) {
      return res.status(400).json({ message: "Token is required" });
    }
    const trimmedToken = token.trim();

    const customerId = req.customerProfile?._id;
    if (!customerId) return res.status(401).json({ message: "Customer profile not found" });

    await DeviceToken.deleteOne({ token: trimmedToken, customer: customerId });
    res.status(200).json({ success: true, message: "Device token deleted" });
  } catch (e) {
    next(e);
  }
};

export default { registerDevice, unregisterDevice };
