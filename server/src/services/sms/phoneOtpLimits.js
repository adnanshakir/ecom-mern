import { createHmac, randomUUID } from "node:crypto";

const hour = 60 * 60_000;
const limits = {
  send: { max: 5, cooldown: 60_000 },
  verify: { max: 25, cooldown: 0 },
};
export const phoneOtpPolicy = { expiresIn: 300, allowedAttempts: 5 };
const mongoNow = { $toLong: "$$NOW" };

function remainingSeconds(requests, action, now) {
  const { max, cooldown } = limits[action];
  const cooldownEnds = (requests.at(-1) ?? 0) + cooldown;
  const quotaResets = requests.length >= max ? requests[0] + hour : 0;
  return Math.max(0, Math.ceil((Math.max(cooldownEnds, quotaResets) - now) / 1000));
}

export async function createPhoneOtpLimiter(db, secret) {
  const collection = db.collection("customerSmsLimits");
  await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  const keyFor = (action, phoneNumber) =>
    createHmac("sha256", secret).update(`${action}:${phoneNumber}`).digest("hex");
  const codeHash = (phoneNumber, code) =>
    createHmac("sha256", secret).update(`otp:${phoneNumber}:${code}`).digest("hex");

  async function reserve(action, phoneNumber) {
    const { max, cooldown } = limits[action];
    const key = keyFor(action, phoneNumber);
    const requestId = randomUUID();
    // Use MongoDB's clock so limits agree across API processes.
    const update = [
      {
        $set: {
          requests: {
            $filter: {
              input: { $ifNull: ["$requests", []] },
              cond: { $gt: ["$$this", { $subtract: [mongoNow, hour] }] },
            },
          },
        },
      },
      {
        $set: {
          allowed: {
            $and: [
              { $lt: [{ $size: "$requests" }, max] },
              {
                $lte: [
                  { $ifNull: [{ $last: "$requests" }, 0] },
                  { $subtract: [mongoNow, cooldown] },
                ],
              },
            ],
          },
        },
      },
      {
        $set: {
          requests: {
            $cond: ["$allowed", { $concatArrays: ["$requests", [mongoNow]] }, "$requests"],
          },
          lastAccepted: { $cond: ["$allowed", requestId, "$lastAccepted"] },
          challenge: { $cond: ["$allowed", "$$REMOVE", "$challenge"] },
          expiresAt: { $cond: ["$allowed", { $add: ["$$NOW", hour] }, "$expiresAt"] },
          checkedAt: mongoNow,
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

    const delay = remainingSeconds(row.requests, action, row.checkedAt);
    if (row.lastAccepted === requestId) return { requestId, delay, retryAfter: 0 };
    return { retryAfter: Math.max(1, delay) };
  }

  return {
    reserve,
    async getSendDelay(phoneNumber) {
      const [row] = await collection
        .aggregate([
          { $match: { _id: keyFor("send", phoneNumber) } },
          { $project: { requests: 1, checkedAt: mongoNow } },
        ])
        .toArray();
      return row ? remainingSeconds(row.requests, "send", row.checkedAt) : 0;
    },
    async markAccepted(phoneNumber, requestId, code) {
      const result = await collection.updateOne(
        {
          _id: keyFor("send", phoneNumber),
          lastAccepted: requestId,
          "challenge.requestId": { $ne: requestId },
        },
        [
          {
            $set: {
              challenge: {
                requestId,
                codeHash: codeHash(phoneNumber, code),
                attempts: 0,
                expiresAt: {
                  $toDate: { $add: [{ $last: "$requests" }, phoneOtpPolicy.expiresIn * 1000] },
                },
              },
            },
          },
        ]
      );
      return result.matchedCount === 1;
    },
    async consume(phoneNumber, code) {
      const hash = codeHash(phoneNumber, code);
      const maxAttempts = phoneOtpPolicy.allowedAttempts;
      // Check provider acceptance, expiry and attempts in the same write that spends the code.
      const row = await collection.findOneAndUpdate(
        {
          _id: keyFor("send", phoneNumber),
          "challenge.codeHash": { $exists: true },
          $expr: {
            $and: [
              { $eq: ["$lastAccepted", "$challenge.requestId"] },
              { $gt: ["$challenge.expiresAt", "$$NOW"] },
            ],
          },
        },
        [
          {
            $set: {
              "challenge.attempts": { $add: ["$challenge.attempts", 1] },
              "challenge.codeHash": {
                $cond: [
                  {
                    $or: [
                      { $eq: ["$challenge.codeHash", hash] },
                      { $gte: ["$challenge.attempts", maxAttempts] },
                    ],
                  },
                  "$$REMOVE",
                  "$challenge.codeHash",
                ],
              },
            },
          },
        ],
        { returnDocument: "before", projection: { challenge: 1 } }
      );
      const challenge = row?.challenge;
      if (challenge?.attempts >= maxAttempts) return { exhausted: true, valid: false };
      return { exhausted: false, valid: challenge?.codeHash === hash };
    },
  };
}
