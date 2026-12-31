import { createHash } from "node:crypto";
import type { Request, RequestHandler, Response } from "express";
import type { Limit, RateLimiter } from "../modules/rate-limit/rate-limiter";
import { AppError } from "../shared/errors";
import { maybeUser } from "./authenticate";

type Rule = Limit & { key: string };

export function rateLimit(
  limiter: RateLimiter,
  ruleFor: (req: Request, res: Response) => Rule | undefined,
): RequestHandler {
  return async (req, res, next) => {
    const rule = ruleFor(req, res);
    if (!rule) return next();
    const { allowed, remaining, retryAfterSeconds } = await limiter.take(rule.key, rule);
    res.set({ "RateLimit-Limit": String(rule.limit), "RateLimit-Remaining": String(remaining) });
    if (!allowed) {
      res.set("Retry-After", String(retryAfterSeconds));
      throw new AppError(429, "RATE_LIMITED", "Too many requests. Please wait and try again");
    }
    next();
  };
}

export interface ApiLimits {
  anonymous: number;
  FREE: number;
  PRO: number;
}

/** Requests per minute: by plan with a valid token, otherwise by IP address. */
export function apiRateLimit(limiter: RateLimiter, limits: ApiLimits): RequestHandler {
  return rateLimit(limiter, (req, res) => {
    const user = maybeUser(res);
    return user
      ? { key: `user:${user.id}`, limit: limits[user.plan], windowSeconds: 60 }
      : { key: `ip:${req.ip}`, limit: limits.anonymous, windowSeconds: 60 };
  });
}

export const passwordLimitByIp = (limiter: RateLimiter, limit: number) =>
  rateLimit(limiter, (req) => ({ key: `auth-ip:${req.ip}`, limit, windowSeconds: 60 }));

/** Also limits guesses that arrive from many addresses. */
export const passwordLimitByEmail = (limiter: RateLimiter, limit: number) =>
  rateLimit(limiter, (req) => {
    const email: unknown = req.body?.email;
    if (typeof email !== "string") return undefined;
    // Hashed, so Redis does not hold email addresses.
    const hash = createHash("sha256").update(email.trim().toLowerCase()).digest("base64url");
    return { key: `auth-email:${hash}`, limit, windowSeconds: 15 * 60 };
  });
