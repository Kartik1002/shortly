import type { RequestHandler, Response } from "express";
import { type CurrentUser, verifyAccessToken } from "../modules/auth/access-token";
import { unauthorized } from "../shared/errors";

/**
 * Reads the access token without rejecting anyone, so that the rate limiter
 * can treat a missing or invalid token as an anonymous caller.
 */
export function identify(secret: string): RequestHandler {
  return (req, res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.get("authorization") ?? "")?.[1];
    res.locals.user = token ? verifyAccessToken(token, secret) : null;
    next();
  };
}

export const requireUser: RequestHandler = (_req, res, next) => {
  currentUser(res);
  next();
};

export function currentUser(res: Response): CurrentUser {
  const user = maybeUser(res);
  if (!user) throw unauthorized();
  return user;
}

export function maybeUser(res: Response): CurrentUser | null {
  return (res.locals.user as CurrentUser | null | undefined) ?? null;
}
