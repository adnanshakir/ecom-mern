import request from "supertest";
import jwt from "jsonwebtoken";
import app from "../app.js";
import User from "../models/admin/user.model.js";
import RefreshToken from "../models/admin/refreshToken.model.js";
import { hashToken } from "../utils/token.js";
import { config } from "../config/config.js";
import { connectTestDB, closeTestDB, clearTestDB } from "./setup.js";

beforeAll(async () => {
  await connectTestDB();
  await RefreshToken.syncIndexes();
});

afterEach(async () => {
  await clearTestDB();
});

afterAll(async () => {
  await closeTestDB();
});

describe("POST /api/auth/register", () => {
  let superAdminToken;

  beforeEach(async () => {
    // seed a super admin directly via the model, bypassing the API
    const admin = await User.create({
      name: "Super Admin",
      email: "super@test.com",
      password: "Test1234!",
      role: "super_admin",
    });

    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: "super@test.com", password: "Test1234!" });

    superAdminToken = loginRes.body.data.accessToken;
  });

  it("rejects registration with no token", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .send({ name: "Test", email: "test@test.com", password: "Test1234!" });

    expect(res.status).toBe(401);
  });

  it("rejects registration from a non-super_admin token", async () => {
    const staffLogin = await User.create({
      name: "Staff User",
      email: "staff@test.com",
      password: "Test1234!",
      role: "staff",
    });

    const staffLoginRes = await request(app)
      .post("/api/auth/login")
      .send({ email: "staff@test.com", password: "Test1234!" });

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${staffLoginRes.body.data.accessToken}`)
      .send({ name: "Test", email: "test2@test.com", password: "Test1234!" });

    expect(res.status).toBe(403);
  });

  it("creates a user when authorized as super_admin", async () => {
    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({
        name: "New Admin",
        email: "newadmin@test.com",
        password: "Test1234!",
        role: "admin",
      });

    expect(res.status).toBe(201);
    expect(res.body.data.email).toBe("newadmin@test.com");
  });

  it("rejects a duplicate email", async () => {
    await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ name: "Dup", email: "dup@test.com", password: "Test1234!" });

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${superAdminToken}`)
      .send({ name: "Dup2", email: "dup@test.com", password: "Test1234!" });

    expect(res.status).toBe(409);
  });
});

describe("POST /api/auth/login", () => {
  beforeEach(async () => {
    await User.create({
      name: "Login Test",
      email: "login@test.com",
      password: "Test1234!",
      role: "staff",
    });
  });

  it("logs in with correct credentials", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "login@test.com", password: "Test1234!" });

    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.headers["set-cookie"]).toBeDefined(); // refreshToken cookie
  });

  it("rejects wrong password", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "login@test.com", password: "WrongPass" });

    expect(res.status).toBe(401);
  });

  it("rejects deactivated user", async () => {
    await User.findOneAndUpdate({ email: "login@test.com" }, { isActive: false });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "login@test.com", password: "Test1234!" });

    expect(res.status).toBe(403);
  });
});

describe("POST /api/auth/refresh, /api/auth/logout, and protected admin routes", () => {
  const ROLES = ["super_admin", "admin", "staff"];

  const extractCookieHeader = (setCookieHeaders = []) =>
    setCookieHeaders.map((c) => c.split(";")[0]).join("; ");

  const extractTokenValue = (setCookieHeaders = []) => {
    const match = setCookieHeaders.map((c) => c.match(/refreshToken=([^;]*)/)).find(Boolean);
    return match ? match[1] : null;
  };

  const expectClearingRefreshCookie = (setCookieHeaders = []) => {
    const cookieStr = setCookieHeaders.find((c) => c.startsWith("refreshToken="));
    expect(cookieStr).toBeDefined();
    expect(cookieStr).toMatch(/^refreshToken=;/);
    expect(cookieStr).toContain(`Path=${config.cookieOptions.path}`);
    if (config.cookieOptions.httpOnly) {
      expect(cookieStr).toContain("HttpOnly");
    }
    const expectedSameSite =
      config.cookieOptions.sameSite.charAt(0).toUpperCase() +
      config.cookieOptions.sameSite.slice(1);
    expect(cookieStr).toContain(`SameSite=${expectedSameSite}`);
    if (config.cookieOptions.secure) {
      expect(cookieStr).toContain("Secure");
    } else {
      expect(cookieStr).not.toContain("Secure");
    }
  };

  const createAndLoginUser = async (role = "admin", suffix = "1") => {
    const email = `${role}-${suffix}@test.com`;
    const user = await User.create({
      name: `${role} User`,
      email,
      password: "Test1234!",
      role,
    });
    const loginRes = await request(app)
      .post("/api/auth/login")
      .send({ email, password: "Test1234!" });
    return {
      user,
      loginRes,
      cookies: extractCookieHeader(loginRes.headers["set-cookie"]),
      rawToken: extractTokenValue(loginRes.headers["set-cookie"]),
      accessToken: loginRes.body.data.accessToken,
    };
  };

  test.each(ROLES)(
    "login sets HttpOnly refreshToken cookie, returns accessToken, and stores SHA-256 hash only (%s)",
    async (role) => {
      const { loginRes, rawToken } = await createAndLoginUser(role);

      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.accessToken).toBeDefined();
      const setCookie = loginRes.headers["set-cookie"].find((c) => c.startsWith("refreshToken="));
      expect(setCookie).toBeDefined();
      expect(setCookie).toContain("HttpOnly");
      expect(rawToken).toBeTruthy();

      // DB must never contain the raw token — only its SHA-256 hash
      const rawDoc = await RefreshToken.findOne({ token: rawToken });
      const hashedDoc = await RefreshToken.findOne({ token: hashToken(rawToken) });
      expect(rawDoc).toBeNull();
      expect(hashedDoc).not.toBeNull();
      expect(hashedDoc.token).toBe(hashToken(rawToken));
      expect(hashedDoc.token).not.toBe(rawToken);
    }
  );

  test.each(ROLES)(
    "refresh rotates token, revokes old with reason 'rotated', and returns accessToken with name, id, role (%s)",
    async (role) => {
      const { user, cookies, rawToken } = await createAndLoginUser(role);

      const res = await request(app).post("/api/auth/refresh").set("Cookie", cookies);

      expect(res.status).toBe(200);
      const accessToken = res.body.data.accessToken;
      expect(accessToken).toBeDefined();

      const decoded = jwt.verify(accessToken, config.jwtSecret.secret);
      expect(decoded.id).toBe(user._id.toString());
      expect(decoded.role).toBe(role);
      expect(decoded.name).toBe(user.name);

      const rotatedToken = extractTokenValue(res.headers["set-cookie"]);
      expect(rotatedToken).toBeTruthy();
      expect(rotatedToken).not.toBe(rawToken);

      const oldDoc = await RefreshToken.findOne({ token: hashToken(rawToken) });
      const newDoc = await RefreshToken.findOne({ token: hashToken(rotatedToken) });
      expect(oldDoc.revoked).toBe(true);
      expect(oldDoc.revokedReason).toBe("rotated");
      expect(oldDoc.revokedAt).toBeInstanceOf(Date);
      expect(newDoc.revoked).toBe(false);
    }
  );

  it("clears refreshToken cookie and returns SESSION_INVALID on 401 for missing, unknown, expired token, and inactive user", async () => {
    // 1. No cookie
    const missingRes = await request(app).post("/api/auth/refresh");
    expect(missingRes.status).toBe(401);
    expect(missingRes.body.code).toBe("SESSION_INVALID");
    expectClearingRefreshCookie(missingRes.headers["set-cookie"]);

    // 2. Unknown token
    const unknownRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", "refreshToken=nonexistent-token");
    expect(unknownRes.status).toBe(401);
    expect(unknownRes.body.code).toBe("SESSION_INVALID");
    expectClearingRefreshCookie(unknownRes.headers["set-cookie"]);

    // 3. Expired token
    const { user, cookies, rawToken } = await createAndLoginUser("admin", "expired");
    await RefreshToken.findOneAndUpdate(
      { token: hashToken(rawToken) },
      { expiresAt: new Date(Date.now() - 1000) }
    );
    const expiredRes = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.code).toBe("SESSION_INVALID");
    expectClearingRefreshCookie(expiredRes.headers["set-cookie"]);

    // 4. Inactive user
    const activeLogin = await createAndLoginUser("staff", "inactive");
    await User.findByIdAndUpdate(activeLogin.user._id, { isActive: false });
    const inactiveRes = await request(app)
      .post("/api/auth/refresh")
      .set("Cookie", activeLogin.cookies);
    expect(inactiveRes.status).toBe(401);
    expect(inactiveRes.body.code).toBe("SESSION_INVALID");
    expectClearingRefreshCookie(inactiveRes.headers["set-cookie"]);
    expect(user).toBeDefined();
  });

  test.each(ROLES)(
    "single session: device 2 login revokes device 1 with 'replaced' and immediately rejects device 1 with SESSION_REPLACED (%s)",
    async (role) => {
      const device1 = await createAndLoginUser(role, "single");

      // Login on device 2 for the same user
      const device2Login = await request(app)
        .post("/api/auth/login")
        .send({ email: `${role}-single@test.com`, password: "Test1234!" });
      expect(device2Login.status).toBe(200);
      const device2Cookies = extractCookieHeader(device2Login.headers["set-cookie"]);

      const device1Doc = await RefreshToken.findOne({ token: hashToken(device1.rawToken) });
      expect(device1Doc.revoked).toBe(true);
      expect(device1Doc.revokedReason).toBe("replaced");
      expect(device1Doc.revokedAt).toBeInstanceOf(Date);

      // Device 1 refresh immediately after device 2 login must fail with SESSION_REPLACED (never gets grace)
      const device1Refresh = await request(app)
        .post("/api/auth/refresh")
        .set("Cookie", device1.cookies);
      expect(device1Refresh.status).toBe(401);
      expect(device1Refresh.body.code).toBe("SESSION_REPLACED");
      expectClearingRefreshCookie(device1Refresh.headers["set-cookie"]);

      // Device 2 refresh still succeeds
      const device2Refresh = await request(app)
        .post("/api/auth/refresh")
        .set("Cookie", device2Cookies);
      expect(device2Refresh.status).toBe(200);
      expect(device2Refresh.body.data.accessToken).toBeDefined();
    }
  );

  it("grants 10s grace (new accessToken, no Set-Cookie) for rotated token, then rejects after 11s with SESSION_INVALID", async () => {
    const { cookies, rawToken } = await createAndLoginUser("admin", "grace");

    // First refresh rotates the token
    const firstRefresh = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(firstRefresh.status).toBe(200);
    expect(firstRefresh.headers["set-cookie"]).toBeDefined();

    // Second refresh with the OLD cookie within 10s uses grace: 200, new accessToken, NO Set-Cookie
    const graceRefresh = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(graceRefresh.status).toBe(200);
    expect(graceRefresh.body.data.accessToken).toBeDefined();
    expect(graceRefresh.headers["set-cookie"]).toBeUndefined();

    // Push revokedAt beyond 10s (11s ago)
    await RefreshToken.collection.updateOne(
      { token: hashToken(rawToken) },
      { $set: { revokedAt: new Date(Date.now() - 11 * 1000) } }
    );

    const lateRes = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(lateRes.status).toBe(401);
    expect(lateRes.body.code).toBe("SESSION_INVALID");
    expectClearingRefreshCookie(lateRes.headers["set-cookie"]);
  });

  it("rejects rotated token inside grace window with SESSION_REPLACED if a newer login occurred", async () => {
    const { user, cookies } = await createAndLoginUser("admin", "grace-replaced");

    // Rotate the token so the old cookie enters the 10s grace window
    const firstRefresh = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(firstRefresh.status).toBe(200);

    // Simulate a newer login on another device right after rotation
    const secondLogin = await request(app)
      .post("/api/auth/login")
      .send({ email: user.email, password: "Test1234!" });
    expect(secondLogin.status).toBe(200);

    // Even inside the 10s grace window, the rotated cookie must be rejected as SESSION_REPLACED
    const graceAfterLogin = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(graceAfterLogin.status).toBe(401);
    expect(graceAfterLogin.body.code).toBe("SESSION_REPLACED");
    expectClearingRefreshCookie(graceAfterLogin.headers["set-cookie"]);
  });

  it("enforces at most one active session per user at the database index level", async () => {
    const { user } = await createAndLoginUser("admin", "unique-idx");

    await expect(
      RefreshToken.create({
        user: user._id,
        token: hashToken("duplicate-active-token"),
        expiresAt: new Date(Date.now() + 60_000),
        revoked: false,
      })
    ).rejects.toMatchObject({ code: 11000 });
  });

  it("handles 3 concurrent refreshes atomically: all 200, exactly one sets cookie, one active token in DB", async () => {
    const { user, cookies } = await createAndLoginUser("admin", "concurrent");

    const responses = await Promise.all([
      request(app).post("/api/auth/refresh").set("Cookie", cookies),
      request(app).post("/api/auth/refresh").set("Cookie", cookies),
      request(app).post("/api/auth/refresh").set("Cookie", cookies),
    ]);

    responses.forEach((res) => {
      expect(res.status).toBe(200);
      expect(res.body.data.accessToken).toBeDefined();
    });

    const responsesWithCookie = responses.filter((res) => Boolean(res.headers["set-cookie"]));
    expect(responsesWithCookie).toHaveLength(1);

    const activeTokens = await RefreshToken.find({ user: user._id, revoked: false });
    expect(activeTokens).toHaveLength(1);
  });

  it("revokes token with reason 'logout', clears cookie, rejects subsequent refresh, and succeeds without cookie", async () => {
    const { cookies, rawToken } = await createAndLoginUser("admin", "logout");

    const logoutRes = await request(app).post("/api/auth/logout").set("Cookie", cookies);
    expect(logoutRes.status).toBe(200);
    expectClearingRefreshCookie(logoutRes.headers["set-cookie"]);

    const doc = await RefreshToken.findOne({ token: hashToken(rawToken) });
    expect(doc.revoked).toBe(true);
    expect(doc.revokedReason).toBe("logout");
    expect(doc.revokedAt).toBeInstanceOf(Date);

    // Later refresh with old cookie fails with SESSION_INVALID
    const afterLogout = await request(app).post("/api/auth/refresh").set("Cookie", cookies);
    expect(afterLogout.status).toBe(401);
    expect(afterLogout.body.code).toBe("SESSION_INVALID");
    expectClearingRefreshCookie(afterLogout.headers["set-cookie"]);

    // Logout without a cookie still succeeds 200 and clears cookie
    const missingLogout = await request(app).post("/api/auth/logout");
    expect(missingLogout.status).toBe(200);
    expectClearingRefreshCookie(missingLogout.headers["set-cookie"]);
  });

  it("protects admin routes: 401 without token, 200 with valid token, 403 for unauthorized role", async () => {
    const unauthRes = await request(app).get("/api/users");
    expect(unauthRes.status).toBe(401);

    const superAdmin = await createAndLoginUser("super_admin", "rbac");
    const admin = await createAndLoginUser("admin", "rbac");
    const staff = await createAndLoginUser("staff", "rbac");

    // Any authenticated role can access /api/users/me
    for (const actor of [superAdmin, admin, staff]) {
      const meRes = await request(app)
        .get("/api/users/me")
        .set("Authorization", `Bearer ${actor.accessToken}`);
      expect(meRes.status).toBe(200);
    }

    // Only super_admin can list users via /api/users
    const superRes = await request(app)
      .get("/api/users")
      .set("Authorization", `Bearer ${superAdmin.accessToken}`);
    expect(superRes.status).toBe(200);

    for (const nonSuper of [admin, staff]) {
      const forbiddenRes = await request(app)
        .get("/api/users")
        .set("Authorization", `Bearer ${nonSuper.accessToken}`);
      expect(forbiddenRes.status).toBe(403);
    }
  });
});
