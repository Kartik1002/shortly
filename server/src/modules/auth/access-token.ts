import jwt from "jsonwebtoken";
import { z } from "zod";

export const TOKEN_ISSUER = "shortly";
export const TOKEN_AUDIENCE = "shortly-api";
export const ACCESS_TOKEN_SECONDS = 15 * 60;

const claims = z.object({ sub: z.uuid(), plan: z.enum(["FREE", "PRO"]).default("FREE") });

export interface CurrentUser {
  id: string;
  /** Copied into the token, so a plan change takes up to 15 minutes. */
  plan: "FREE" | "PRO";
}

export function signAccessToken(user: CurrentUser, secret: string): string {
  return jwt.sign({ plan: user.plan }, secret, {
    subject: user.id,
    issuer: TOKEN_ISSUER,
    audience: TOKEN_AUDIENCE,
    expiresIn: ACCESS_TOKEN_SECONDS,
  });
}

/** Returns null for every kind of invalid token. */
export function verifyAccessToken(token: string, secret: string): CurrentUser | null {
  try {
    // Naming the algorithm stops a token from choosing its own.
    const payload = claims.parse(
      jwt.verify(token, secret, { algorithms: ["HS256"], issuer: TOKEN_ISSUER, audience: TOKEN_AUDIENCE }),
    );
    return { id: payload.sub, plan: payload.plan };
  } catch {
    return null;
  }
}
