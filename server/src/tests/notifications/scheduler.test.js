import { jest } from "@jest/globals";
import { createNotificationTestMocks, useFakeClock } from "./_helpers.js";

const { connectTestDB, closeTestDB, clearTestDB } = await import("../setup.js");
await import("../../config/config.js");
delete process.env.FIREBASE_SERVICE_ACCOUNT_B64;
delete process.env.ENABLE_PUSH_STUB;

const mockCtrl = createNotificationTestMocks();

const { startNotificationScheduler } = await import("../../services/notificationService.js");
const { default: Notification } = await import("../../models/admin/notification.model.js");
const { default: NotificationTemplate } =
  await import("../../models/admin/notificationTemplate.model.js");
const { default: CustomerProfile } = await import("../../models/customer/customer.model.js");
const { default: Cart } = await import("../../models/customer/cart.model.js");
const { default: DeviceToken } = await import("../../models/customer/deviceToken.model.js");
const { default: Category } = await import("../../models/admin/category.model.js");
const { default: Brand } = await import("../../models/admin/brand.model.js");
const { default: Product } = await import("../../models/admin/product.model.js");
const { default: ProductVariant } = await import("../../models/admin/productVariant.model.js");
const { seedNotificationTemplates } = await import("../../seed/notificationTemplates.js");

beforeAll(async () => {
  await connectTestDB();
}, 30000);

beforeEach(async () => {
  mockCtrl.reset();
  await clearTestDB();
  await seedNotificationTemplates();
  process.env.NODE_ENV = "test";
  delete process.env.ENABLE_PUSH_STUB;
  delete process.env.DISABLE_SCHEDULER;
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  delete process.env.DISABLE_SCHEDULER;
});

afterAll(async () => {
  await closeTestDB();
});

describe("Notification scheduler", () => {
  it("registers NO cron jobs when DISABLE_SCHEDULER=true", () => {
    process.env.DISABLE_SCHEDULER = "true";
    startNotificationScheduler();
    expect(mockCtrl.mocks.cronScheduleMock).toHaveBeenCalledTimes(0);
    expect(mockCtrl.state.cronJobs).toHaveLength(0);
  });

  it("sends due scheduled notification once and ignores future and cancelled notifications", async () => {
    useFakeClock("2026-11-27T10:00:00.000Z");
    startNotificationScheduler();
    expect(mockCtrl.state.cronJobs).toHaveLength(2);
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    const due = await Notification.create({
      title: "Due Now",
      channel: "app",
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T09:59:00.000Z"),
    });
    const future = await Notification.create({
      title: "Future",
      channel: "app",
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T10:05:00.000Z"),
    });
    const cancelled = await Notification.create({
      title: "Cancelled",
      channel: "app",
      status: "cancelled",
      scheduledAt: new Date("2026-11-27T09:50:00.000Z"),
    });

    await dispatchTick();
    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(1);
    expect(mockCtrl.state.sendCalls[0].notification.title).toBe("Due Now");

    expect((await Notification.findById(due._id)).status).toBe("sent");
    expect((await Notification.findById(future._id)).status).toBe("scheduled");
    expect((await Notification.findById(cancelled._id)).status).toBe("cancelled");
  });

  it("claims a notification only once when two scheduler ticks run concurrently", async () => {
    useFakeClock("2026-11-27T10:00:00.000Z");
    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    const due = await Notification.create({
      title: "Concurrent Claim",
      channel: "app",
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T09:59:00.000Z"),
    });

    await Promise.all([dispatchTick(), dispatchTick()]);
    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(1);
    expect((await Notification.findById(due._id)).status).toBe("sent");
  });

  it("recovers expired claims properly and leaves unexpired claims untouched", async () => {
    const nowIso = "2026-11-27T10:10:00.000Z";
    useFakeClock(nowIso);
    const nowMs = Date.now();
    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    const alreadySent = await Notification.create({
      title: "Already Sent",
      channel: "app",
      status: "sending",
      sentAt: new Date(nowMs - 6 * 60 * 1000),
      claimExpiresAt: new Date(nowMs - 1000),
    });
    const appUnknown = await Notification.create({
      title: "App Unknown",
      channel: "app",
      status: "sending",
      claimExpiresAt: new Date(nowMs - 1000),
    });
    const bothUnknown = await Notification.create({
      title: "Both Unknown",
      channel: "both",
      status: "sending",
      claimExpiresAt: new Date(nowMs - 1000),
    });
    const webExpired = await Notification.create({
      title: "Web Expired",
      channel: "web",
      tickerDurationHours: 6,
      status: "sending",
      dispatchLock: true,
      claimExpiresAt: new Date(nowMs - 1000),
    });
    const unexpired = await Notification.create({
      title: "Unexpired",
      channel: "app",
      status: "sending",
      claimExpiresAt: new Date(nowMs + 60 * 1000),
    });

    await dispatchTick();

    // Never sends app or both on expired claim recovery; web-only does not call Firebase
    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(0);

    const s1 = await Notification.findById(alreadySent._id).lean();
    expect(s1.status).toBe("sent");
    expect(s1.claimExpiresAt).toBeUndefined();

    const s2 = await Notification.findById(appUnknown._id).lean();
    expect(s2.status).toBe("failed");
    expect(s2.claimExpiresAt).toBeUndefined();
    expect(s2.result).toEqual({
      ok: false,
      error:
        "Claim expired with unknown provider delivery outcome; delivery aborted to prevent duplicates",
    });

    const s3 = await Notification.findById(bothUnknown._id).lean();
    expect(s3.status).toBe("failed");

    const s4 = await Notification.findById(webExpired._id).select("+dispatchLock").lean();
    expect(s4.status).toBe("sent");
    expect(s4.dispatchLock).toBe(false);
    expect(s4.tickerEndsAt.toISOString()).toBe(new Date(nowMs + 6 * 3600 * 1000).toISOString());

    const s5 = await Notification.findById(unexpired._id).lean();
    expect(s5.status).toBe("sending");
  });

  it("respects max 20 due notifications per tick", async () => {
    useFakeClock("2026-11-27T10:00:00.000Z");
    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    await Notification.insertMany(
      Array.from({ length: 25 }, (_, i) => ({
        title: `Batch ${i}`,
        channel: "app",
        status: "scheduled",
        scheduledAt: new Date("2026-11-27T09:50:00.000Z"),
      }))
    );

    await dispatchTick();
    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(20);
    expect(await Notification.countDocuments({ status: "sent" })).toBe(20);
    expect(await Notification.countDocuments({ status: "scheduled" })).toBe(5);

    await dispatchTick();
    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(25);
    expect(await Notification.countDocuments({ status: "sent" })).toBe(25);
  });

  it("runs cart reminder job only during IST hours 10..19 and survives exceptions", async () => {
    await NotificationTemplate.updateOne({ key: "cart_reminder" }, { enabled: true });

    const cat = await Category.create({ name: "C", slug: "c" });
    const brand = await Brand.create({ name: "B", slug: "b" });
    const prod = await Product.create({
      name: "Shirt",
      slug: "shirt",
      category: cat._id,
      brand: brand._id,
      status: "active",
    });
    const variant = await ProductVariant.create({
      product: prod._id,
      sku: "S-1",
      price: 500,
      stock: 5,
    });
    const cust = await CustomerProfile.create({ authUserId: "cr-1", isActive: true });
    await DeviceToken.create({ customer: cust._id, token: "tok-cr-1" });
    const cart = await Cart.create({
      customer: cust._id,
      items: [{ variant: variant._id, quantity: 1 }],
    });

    startNotificationScheduler();
    const cartJob = mockCtrl.state.cronJobs[1].cb;

    // 09:59 IST = 04:29 UTC -> outside (hour 9)
    useFakeClock("2026-11-27T04:29:00.000Z");
    await Cart.collection.updateOne(
      { _id: cart._id },
      { $set: { updatedAt: new Date(Date.now() - 30 * 3600 * 1000) } }
    );
    await cartJob();
    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(0);

    // 20:00 IST = 14:30 UTC -> outside (hour 20)
    useFakeClock("2026-11-27T14:30:00.000Z");
    await Cart.collection.updateOne(
      { _id: cart._id },
      { $set: { updatedAt: new Date(Date.now() - 30 * 3600 * 1000) } }
    );
    await cartJob();
    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(0);

    // Day boundary 00:00 IST = 18:30 UTC previous day -> outside (hour 0)
    useFakeClock("2026-11-26T18:30:00.000Z");
    await Cart.collection.updateOne(
      { _id: cart._id },
      { $set: { updatedAt: new Date(Date.now() - 30 * 3600 * 1000) } }
    );
    await cartJob();
    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(0);

    // 10:00 IST = 04:30 UTC -> inside (hour 10), force an error on first run to prove job survives
    useFakeClock("2026-11-27T04:30:00.000Z");
    await Cart.collection.updateOne(
      { _id: cart._id },
      { $set: { updatedAt: new Date(Date.now() - 30 * 3600 * 1000) } }
    );
    mockCtrl.setSendEachHandler(async () => {
      throw new Error("Transient FCM crash");
    });
    await expect(cartJob()).resolves.toBeUndefined();
    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(1);

    // Next tick at 19:59 IST = 14:29 UTC -> inside (hour 19), recovers and sends!
    mockCtrl.setSendEachHandler(null);
    useFakeClock("2026-11-27T14:29:00.000Z");
    await Cart.collection.updateOne(
      { _id: cart._id },
      { $set: { updatedAt: new Date(Date.now() - 30 * 3600 * 1000) } }
    );
    await cartJob();
    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(2);

    // Dispatch tick survives DB error cleanly
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;
    jest.spyOn(Notification, "find").mockImplementationOnce(() => {
      throw new Error("Scheduler DB glitch");
    });
    await expect(dispatchTick()).resolves.toBeUndefined();
  });

  it("aborts an expired worker before sendToTopic and preserves recovered state, while allowing completion before expiry", async () => {
    const cat = await Category.create({ name: "RaceCat", slug: "race-cat" });
    const brand = await Brand.create({ name: "RaceBrand", slug: "race-brand" });
    const prod = await Product.create({
      name: "Race Product",
      slug: "race-prod",
      category: cat._id,
      brand: brand._id,
      status: "active",
      images: [{ url: "https://ik.imagekit.io/test/race-prod.jpg" }],
    });

    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    // 1. Slow lookup outlives 5m claim timeout -> second tick marks failed; slow worker must not send or overwrite
    useFakeClock("2026-11-27T10:00:00.000Z");
    const expiredRace = await Notification.create({
      title: "Race Expired",
      channel: "app",
      link: "/product/race-prod",
      autoImage: true,
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T09:59:00.000Z"),
    });

    let enteredExpired;
    const expiredStarted = new Promise((r) => {
      enteredExpired = r;
    });
    let releaseExpired;
    const expiredGate = new Promise((r) => {
      releaseExpired = r;
    });
    jest.spyOn(Product, "findOne").mockImplementationOnce(() => ({
      select: () => ({
        lean: async () => {
          enteredExpired();
          await expiredGate;
          return { _id: prod._id, images: [{ url: "https://ik.imagekit.io/test/race-prod.jpg" }] };
        },
      }),
    }));

    const tick1 = dispatchTick();
    await expiredStarted;

    // Advance past 5-minute claim expiry and run recovery tick while worker 1 is still blocked
    jest.setSystemTime(new Date("2026-11-27T10:06:00.000Z"));
    await dispatchTick();

    const recovered = await Notification.findById(expiredRace._id)
      .select("+dispatchLock +claimId")
      .lean();
    expect(recovered.status).toBe("failed");
    expect(recovered.dispatchLock).toBe(false);
    expect(recovered.claimId).toBeUndefined();

    releaseExpired();
    await tick1;

    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(0);
    const afterRelease = await Notification.findById(expiredRace._id).lean();
    expect(afterRelease.status).toBe("failed");
    expect(afterRelease.result.error).toContain("Claim expired");

    // 2. Control: lookup finishes before 5m claim timeout -> overlapping tick leaves it alone, worker completes send
    useFakeClock("2026-11-27T11:00:00.000Z");
    const okRace = await Notification.create({
      title: "Race Timely",
      channel: "app",
      link: "/product/race-prod",
      autoImage: true,
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T10:59:00.000Z"),
    });

    let enteredOk;
    const okStarted = new Promise((r) => {
      enteredOk = r;
    });
    let releaseOk;
    const okGate = new Promise((r) => {
      releaseOk = r;
    });
    jest.spyOn(Product, "findOne").mockImplementationOnce(() => ({
      select: () => ({
        lean: async () => {
          enteredOk();
          await okGate;
          return { _id: prod._id, images: [{ url: "https://ik.imagekit.io/test/race-prod.jpg" }] };
        },
      }),
    }));

    const tickOk = dispatchTick();
    await okStarted;

    jest.setSystemTime(new Date("2026-11-27T11:02:00.000Z"));
    await dispatchTick();
    expect((await Notification.findById(okRace._id).lean()).status).toBe("sending");

    releaseOk();
    await tickOk;

    expect(mockCtrl.mocks.sendMock).toHaveBeenCalledTimes(1);
    expect(mockCtrl.state.sendCalls[0].notification.imageUrl).toBe(
      "https://ik.imagekit.io/test/race-prod.jpg?tr=w-800,h-400,fo-auto,q-70"
    );
    const finalOk = await Notification.findById(okRace._id).select("+dispatchLock +claimId").lean();
    expect(finalOk.status).toBe("sent");
    expect(finalOk.dispatchLock).toBe(false);
    expect(finalOk.claimId).toBeUndefined();
  });

  it("recovers notifications stuck in sending with a stale dispatchLock=true and expired claim instead of staying stuck", async () => {
    const nowIso = "2026-11-27T12:00:00.000Z";
    useFakeClock(nowIso);
    const nowMs = Date.now();
    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    const stuckApp = await Notification.create({
      title: "Stuck App",
      channel: "app",
      status: "sending",
      dispatchLock: true,
      claimId: "stale-claim-app",
      claimExpiresAt: new Date(nowMs - 5000),
    });
    const stuckSent = await Notification.create({
      title: "Stuck Already Sent",
      channel: "both",
      status: "sending",
      sentAt: new Date(nowMs - 6 * 60 * 1000),
      dispatchLock: true,
      claimId: "stale-claim-sent",
      claimExpiresAt: new Date(nowMs - 5000),
    });
    const stuckWeb = await Notification.create({
      title: "Stuck Web",
      channel: "web",
      tickerDurationHours: 4,
      status: "sending",
      dispatchLock: true,
      claimId: "stale-claim-web",
      claimExpiresAt: new Date(nowMs - 5000),
    });

    await dispatchTick();

    const rApp = await Notification.findById(stuckApp._id).select("+dispatchLock +claimId").lean();
    expect(rApp.status).toBe("failed");
    expect(rApp.dispatchLock).toBe(false);
    expect(rApp.claimId).toBeUndefined();
    expect(rApp.claimExpiresAt).toBeUndefined();

    const rSent = await Notification.findById(stuckSent._id)
      .select("+dispatchLock +claimId")
      .lean();
    expect(rSent.status).toBe("sent");
    expect(rSent.dispatchLock).toBe(false);
    expect(rSent.claimId).toBeUndefined();
    expect(rSent.claimExpiresAt).toBeUndefined();

    const rWeb = await Notification.findById(stuckWeb._id).select("+dispatchLock +claimId").lean();
    expect(rWeb.status).toBe("sent");
    expect(rWeb.dispatchLock).toBe(false);
    expect(rWeb.claimId).toBeUndefined();
    expect(rWeb.claimExpiresAt).toBeUndefined();
    expect(rWeb.tickerEndsAt.toISOString()).toBe(new Date(nowMs + 4 * 3600 * 1000).toISOString());
  });

  it("aborts segment dispatch without calling sendEach if recovery expires claim while DeviceToken.find is pending", async () => {
    const cat = await Category.create({ name: "SegRaceCat", slug: "seg-race-cat" });
    const brand = await Brand.create({ name: "SegRaceBrand", slug: "seg-race-brand" });
    const prod = await Product.create({
      name: "Seg Race Prod",
      slug: "seg-race-prod",
      category: cat._id,
      brand: brand._id,
      status: "active",
    });
    const variant = await ProductVariant.create({
      product: prod._id,
      sku: "SR-1",
      price: 500,
      stock: 5,
    });
    const cust = await CustomerProfile.create({ authUserId: "seg-race-u1", isActive: true });
    await Cart.create({ customer: cust._id, items: [{ variant: variant._id, quantity: 1 }] });
    const tokDoc = await DeviceToken.create({ customer: cust._id, token: "tok-seg-race-1" });

    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    useFakeClock("2026-11-27T10:00:00.000Z");
    const notif = await Notification.create({
      title: "Segment Token Race",
      channel: "app",
      audience: { type: "segment", segment: "cart" },
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T09:59:00.000Z"),
    });

    let enteredLookup;
    const lookupStarted = new Promise((r) => {
      enteredLookup = r;
    });
    let releaseLookup;
    const lookupGate = new Promise((r) => {
      releaseLookup = r;
    });
    jest.spyOn(DeviceToken, "find").mockImplementationOnce(() => ({
      lean: async () => {
        enteredLookup();
        await lookupGate;
        return [tokDoc.toObject()];
      },
    }));

    const tick1 = dispatchTick();
    await lookupStarted;

    // Advance past 5m claim expiry and run recovery while DeviceToken.find is still pending
    jest.setSystemTime(new Date("2026-11-27T10:06:00.000Z"));
    await dispatchTick();

    const recovered = await Notification.findById(notif._id)
      .select("+dispatchLock +claimId")
      .lean();
    expect(recovered.status).toBe("failed");
    expect(recovered.dispatchLock).toBe(false);
    expect(recovered.claimId).toBeUndefined();

    releaseLookup();
    await tick1;

    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(0);
    const afterRelease = await Notification.findById(notif._id)
      .select("+dispatchLock +claimId")
      .lean();
    expect(afterRelease.status).toBe("failed");
    expect(afterRelease.dispatchLock).toBe(false);
    expect(afterRelease.result.error).toContain("Claim expired");
  });

  it("protects an actively delivering long segmented batch from expiry recovery and persists sent with stats", async () => {
    const cat = await Category.create({ name: "LongSegCat", slug: "long-seg-cat" });
    const brand = await Brand.create({ name: "LongSegBrand", slug: "long-seg-brand" });
    const prod = await Product.create({
      name: "Long Seg Prod",
      slug: "long-seg-prod",
      category: cat._id,
      brand: brand._id,
      status: "active",
    });
    const variant = await ProductVariant.create({
      product: prod._id,
      sku: "LS-1",
      price: 500,
      stock: 5000,
    });

    const customers = await CustomerProfile.insertMany(
      Array.from({ length: 501 }, (_, i) => ({ authUserId: `long-seg-${i}`, isActive: true }))
    );
    await Cart.insertMany(
      customers.map((c) => ({ customer: c._id, items: [{ variant: variant._id, quantity: 1 }] }))
    );
    await DeviceToken.insertMany(
      customers.map((c, i) => ({ customer: c._id, token: `tok-long-${i}` }))
    );

    startNotificationScheduler();
    const dispatchTick = mockCtrl.state.cronJobs[0].cb;

    useFakeClock("2026-11-27T10:00:00.000Z");
    const notif = await Notification.create({
      title: "Long Segment Batch",
      channel: "app",
      audience: { type: "segment", segment: "cart" },
      status: "scheduled",
      scheduledAt: new Date("2026-11-27T09:59:00.000Z"),
    });

    let enteredFirstChunk;
    const firstChunkStarted = new Promise((r) => {
      enteredFirstChunk = r;
    });
    let releaseFirstChunk;
    const firstChunkGate = new Promise((r) => {
      releaseFirstChunk = r;
    });
    let chunkCall = 0;
    mockCtrl.setSendEachHandler(async (msgs) => {
      chunkCall++;
      if (chunkCall === 1) {
        enteredFirstChunk();
        await firstChunkGate;
      }
      return {
        successCount: msgs.length,
        failureCount: 0,
        responses: msgs.map((_, idx) => ({ success: true, messageId: `msg-${chunkCall}-${idx}` })),
      };
    });

    const tick1 = dispatchTick();
    await firstChunkStarted;

    // Advance past original 5m claim window while chunk 1 is still delivering and run recovery tick
    jest.setSystemTime(new Date("2026-11-27T10:06:00.000Z"));
    await dispatchTick();

    const midDelivery = await Notification.findById(notif._id)
      .select("+dispatchLock +claimId")
      .lean();
    expect(midDelivery.status).toBe("sending");
    expect(midDelivery.dispatchLock).toBe(true);
    expect(midDelivery.claimId).toBeTruthy();
    expect(midDelivery.claimExpiresAt.getTime()).toBeGreaterThan(Date.now());

    releaseFirstChunk();
    await tick1;

    expect(mockCtrl.mocks.sendEachMock).toHaveBeenCalledTimes(2);
    const completed = await Notification.findById(notif._id)
      .select("+dispatchLock +claimId")
      .lean();
    expect(completed.status).toBe("sent");
    expect(completed.stats).toEqual({
      targeted: 501,
      withDevice: 501,
      delivered: 501,
      failed: 0,
    });
    expect(completed.dispatchLock).toBe(false);
    expect(completed.claimId).toBeUndefined();
    expect(completed.claimExpiresAt).toBeUndefined();
  });
});
