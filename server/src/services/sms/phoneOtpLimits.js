import { createHmac, randomUUID } from "node:crypto";

const hour = 60 * 60_000;
const limits = {
  send: { max: 5, cooldown: 60_000 },
  verify: { max: 25, cooldown: 0 },
};

export async function createPhoneOtpLimiter(db, secret) {
  const collection = db.collection("customerSmsLimits");
  await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  const keyFor = (action, phoneNumber) =>
    createHmac("sha256", secret).update(`${action}:${phoneNumber}`).digest("hex");

  async function reserve(action, phoneNumber) {
    const { max, cooldown } = limits[action];
    const key = keyFor(action, phoneNumber);
    const requestId = randomUUID();
    // Use MongoDB's clock so limits agree across API processes.
    const now = { $toLong: "$$NOW" };
    const update = [
      {
        $set: {
          requests: {
            $filter: {
              input: { $ifNull: ["$requests", []] },
              cond: { $gt: ["$$this", { $subtract: [now, hour] }] },
            },
          },
        },
      },
      {
        $set: {
          allowed: {
            $and: [
              { $lt: [{ $size: "$requests" }, max] },
              { $lte: [{ $ifNull: [{ $last: "$requests" }, 0] }, { $subtract: [now, cooldown] }] },
            ],
          },
        },
      },
      {
        $set: {
          requests: { $cond: ["$allowed", { $concatArrays: ["$requests", [now]] }, "$requests"] },
          lastAccepted: { $cond: ["$allowed", requestId, "$lastAccepted"] },
          expiresAt: { $cond: ["$allowed", { $add: ["$$NOW", hour] }, "$expiresAt"] },
        },
      },
      { $unset: "allowed" },
    ];

    const consume = () =>
      collection.findOneAndUpdate({ _id: key }, update, { upsert: true, returnDocument: "after" });
    let row;
    try {
      row = await consume();
    } catch (error) {
      if (error.code !== 11000) throw error;
      // Concurrent requests can both attempt to insert the initial record.
      row = await consume();
    }

    const cooldownEnds = row.requests.at(-1) + cooldown;
    const quotaResets = row.requests.length >= max ? row.requests[0] + hour : 0;
    const nextAllowedAt = Math.max(cooldownEnds, quotaResets);
    if (row.lastAccepted === requestId) return { requestId, nextAllowedAt, retryAfter: 0 };
    return { retryAfter: Math.max(1, Math.ceil((nextAllowedAt - Date.now()) / 1000)) };
  }

  return {
    reserve,
    async markAccepted(phoneNumber, requestId) {
      const result = await collection.updateOne(
        { _id: keyFor("send", phoneNumber), lastAccepted: requestId },
        { $set: { deliveryAccepted: requestId } }
      );
      return result.matchedCount === 1;
    },
    async wasAccepted(phoneNumber) {
      const attempt = await collection.findOne(
        { _id: keyFor("send", phoneNumber) },
        { projection: { lastAccepted: 1, deliveryAccepted: 1 } }
      );
      return Boolean(
        attempt?.deliveryAccepted && attempt.deliveryAccepted === attempt.lastAccepted
      );
    },
  };
}
