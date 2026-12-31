import type { PrismaClient } from "@shortly/database";
import request, { type Response } from "supertest";
import { connectTestDatabase, resetDatabase } from "../../packages/database/test/test-database";
import type { Application } from "../src/app";
import { hashPassword, verifyPassword } from "../src/modules/auth/password";
import { createTestApplication } from "./helpers";

const credentials = { email: "Ada@Example.com", password: "correct horse battery" };
let db: PrismaClient;
let app: Application;

beforeAll(() => {
  db = connectTestDatabase();
  app = createTestApplication();
});
beforeEach(() => resetDatabase(db));
afterAll(async () => {
  await app.close();
  await db.$disconnect();
});

const auth = (path: string, body?: object, cookie?: string) => {
  const call = request(app.http).post(`/api/v1/auth/${path}`);
  if (cookie) call.set("Cookie", cookie);
  return call.send(body);
};
const cookieOf = (response: Response) => String(response.headers["set-cookie"]).split(";")[0] ?? "";
const register = async () => {
  const response = await auth("register", credentials);
  expect(response.status).toBe(201);
  return response;
};
/** Moves the last refresh into the past, beyond the window for parallel tabs. */
const leaveRaceWindow = () => db.session.updateMany({ data: { rotatedAt: new Date(Date.now() - 60_000) } });

describe("passwords", () => {
  test("hashes are salted and verify only the right password", async () => {
    const [first, second] = [await hashPassword("a password"), await hashPassword("a password")];
    expect(first).not.toBe(second);
    expect(await verifyPassword("a password", first)).toBe(true);
    expect(await verifyPassword("another one", first)).toBe(false);
    expect(await verifyPassword("anything", undefined)).toBe(false);
    expect(await verifyPassword("!", "!")).toBe(false);
  });
});

describe("register and login", () => {
  test("registers, stores only a hash, and returns a working token", async () => {
    const response = await register();
    expect(response.body.user).toEqual({ id: expect.any(String), email: "ada@example.com", plan: "FREE" });
    expect((await db.user.findFirstOrThrow()).passwordHash).toMatch(/^scrypt\$15\$8\$3\$/);

    const me = await request(app.http).get("/api/v1/auth/me").auth(response.body.accessToken, { type: "bearer" });
    expect(me.body.email).toBe("ada@example.com");
  });

  test("the refresh token is only in a protected cookie", async () => {
    const response = await register();
    const cookie = String(response.headers["set-cookie"]);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
    expect(JSON.stringify(response.body)).not.toContain(cookieOf(response).split("=")[1]);
  });

  test("the cookie is Secure in production", async () => {
    const production = createTestApplication({ NODE_ENV: "production" });
    const response = await request(production.http).post("/api/v1/auth/register").send(credentials);
    expect(String(response.headers["set-cookie"])).toMatch(/Secure/);
    await production.close();
  });

  test("10 parallel registrations create one account", async () => {
    const statuses = await Promise.all(
      Array.from({ length: 10 }, async () => (await auth("register", credentials)).status),
    );
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(9);
  });

  test("a wrong password and an unknown email look the same", async () => {
    await register();
    const wrong = await auth("login", { ...credentials, password: "wrong password" });
    const unknown = await auth("login", { ...credentials, email: "nobody@example.com" });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
    expect(wrong.body.error.code).toBe(unknown.body.error.code);
    expect((await auth("login", credentials)).status).toBe(200);
  });

  test.each([
    { ...credentials, email: "not-an-email" },
    { ...credentials, password: "short" },
    { ...credentials, plan: "PRO" },
    {},
  ])("rejects invalid registration %#", async (body) => {
    expect((await auth("register", body)).status).toBe(400);
  });
});

describe("refresh tokens", () => {
  test("each token works once, and the new one keeps the login alive", async () => {
    const first = cookieOf(await register());
    const second = await auth("refresh", undefined, first);
    expect(second.status).toBe(200);
    expect(cookieOf(second)).not.toBe(first);
    expect((await auth("refresh", undefined, cookieOf(second))).status).toBe(200);
  });

  test("reusing an old token ends the login, also for the newest token", async () => {
    const stolen = cookieOf(await register());
    const current = cookieOf(await auth("refresh", undefined, stolen));
    await leaveRaceWindow();
    expect((await auth("refresh", undefined, stolen)).status).toBe(401);
    expect((await auth("refresh", undefined, current)).status).toBe(401);
  });

  test("parallel refreshes: one wins and nobody is logged out", async () => {
    const cookie = cookieOf(await register());
    const responses = await Promise.all(
      Array.from({ length: 5 }, async () => auth("refresh", undefined, cookie)),
    );
    const winners = responses.filter(({ status }) => status === 200);
    expect(winners).toHaveLength(1);
    expect(responses.filter(({ status }) => status === 409)).toHaveLength(4);
    expect((await auth("refresh", undefined, cookieOf(winners[0]!))).status).toBe(200);
  });

  test("logout revokes one login, logout-all revokes every login", async () => {
    await register();
    const phone = await auth("login", credentials);
    const laptop = await auth("login", credentials);
    const tablet = await auth("login", credentials);

    expect((await auth("logout", undefined, cookieOf(phone))).status).toBe(204);
    expect((await auth("refresh", undefined, cookieOf(phone))).status).toBe(401);
    expect((await auth("refresh", undefined, cookieOf(laptop))).status).toBe(200);

    await auth("logout-all").auth(tablet.body.accessToken, { type: "bearer" }).expect(204);
    expect((await auth("refresh", undefined, cookieOf(tablet))).status).toBe(401);
  });

  test("rejects expired, malformed and missing tokens", async () => {
    const cookie = cookieOf(await register());
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    for (const bad of [cookie, "shortly_refresh=nonsense", undefined]) {
      expect((await auth("refresh", undefined, bad)).status).toBe(401);
    }
  });

  test("the database never holds the token itself", async () => {
    const secret = cookieOf(await register()).split(".")[1] ?? "";
    const { tokenHash } = await db.session.findFirstOrThrow();
    expect(tokenHash).toHaveLength(32);
    expect(Buffer.from(tokenHash).equals(Buffer.from(secret, "base64url"))).toBe(false);
  });
});
