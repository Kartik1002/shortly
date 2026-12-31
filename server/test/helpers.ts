import jwt from "jsonwebtoken";
import { type Application, createApplication } from "../src/app";
import { loadConfig } from "../src/config/env";
import { TOKEN_AUDIENCE, TOKEN_ISSUER } from "../src/modules/auth/access-token";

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
      // High enough that only the rate-limit tests reach them.
      RATE_LIMIT_ANONYMOUS: "100000",
      RATE_LIMIT_FREE: "100000",
      RATE_LIMIT_AUTH: "100000",
      ...env,
    }),
  );
}

export function tokenFor(
  userId: string,
  options: jwt.SignOptions = {},
  secret = JWT_SECRET,
  plan = "FREE",
): string {
  return jwt.sign({ plan }, secret, {
    subject: userId,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
    expiresIn: "5m",
    ...options,
  });
}
