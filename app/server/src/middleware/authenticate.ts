import type { RequestHandler, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { unauthorized } from "../shared/errors";

export const TOKEN_ISSUER = "shortly";
export const TOKEN_AUDIENCE = "shortly-api";

const claims = z.object({ sub: z.uuid() });

/**
 * Verifies the access token and stores the user's ID for later handlers.
 * Registration and login, which issue these tokens, are a later feature.
 */
export function authenticate(secret: string): RequestHandler {
  return (req, res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.get("authorization") ?? "")?.[1];
    if (!token) throw unauthorized();
    try {
      // Naming the algorithm stops a token from choosing its own.
      const payload = jwt.verify(token, secret, {
        algorithms: ["HS256"],
        issuer: TOKEN_ISSUER,
        audience: TOKEN_AUDIENCE,
      });
      res.locals.userId = claims.parse(payload).sub;
    } catch {
      throw unauthorized();
    }
    next();
  };
}

export function currentUserId(res: Response): string {
  const { userId } = res.locals;
  if (typeof userId !== "string") throw unauthorized();
  return userId;
}
