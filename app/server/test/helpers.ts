import jwt from "jsonwebtoken";
import { type Application, createApplication } from "../src/app";
import { loadConfig } from "../src/config/env";
import { TOKEN_AUDIENCE, TOKEN_ISSUER } from "../src/middleware/authenticate";

export const JWT_SECRET = "test-secret-that-is-long-enough-for-hs256";

export function createTestApplication(env: Record<string, string> = {}): Application {
  return createApplication(
    loadConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: process.env.TEST_DATABASE_URL,
      JWT_SECRET,
      PUBLIC_BASE_URL: "https://sho.rt",
      PLATFORM_HOSTNAMES: "sho.rt,127.0.0.1",
      ...env,
    }),
  );
}

export function tokenFor(userId: string, options: jwt.SignOptions = {}, secret = JWT_SECRET): string {
  return jwt.sign({}, secret, {
    subject: userId,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
    expiresIn: "5m",
    ...options,
  });
}
