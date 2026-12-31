import { type CookieOptions, type Request, type RequestHandler, type Response, Router } from "express";
import { currentUser, requireUser } from "../../middleware/authenticate";
import { AppError } from "../../shared/errors";
import { loginSchema, registerSchema } from "./auth.schemas";
import { type AuthResult, type AuthService, SESSION_SECONDS } from "./auth.service";

export const REFRESH_COOKIE = "shortly_refresh";

export interface AuthRouteOptions {
  /** Browsers send Secure cookies over HTTPS only. */
  secureCookie: boolean;
  /** Strict limits for password checks. */
  limitByIp: RequestHandler;
  limitByEmail: RequestHandler;
}

export function authRoutes(auth: AuthService, options: AuthRouteOptions): Router {
  const cookie: CookieOptions = {
    httpOnly: true, // Page scripts cannot read it.
    secure: options.secureCookie,
    sameSite: "strict", // Other sites cannot make the browser send it.
    path: "/api/v1/auth",
  };
  const send = (res: Response, status: number, { refreshToken, body }: AuthResult) =>
    res
      .status(status)
      .cookie(REFRESH_COOKIE, refreshToken, { ...cookie, maxAge: SESSION_SECONDS * 1_000 })
      .json(body);

  const router = Router();
  router.post("/register", options.limitByIp, async (req, res) => {
    send(res, 201, await auth.register(registerSchema.parse(req.body)));
  });
  router.post("/login", options.limitByIp, options.limitByEmail, async (req, res) => {
    send(res, 200, await auth.login(loginSchema.parse(req.body)));
  });
  router.post("/refresh", async (req, res) => {
    try {
      send(res, 200, await auth.refresh(refreshCookie(req)));
    } catch (error) {
      if (error instanceof AppError && error.status === 401) res.clearCookie(REFRESH_COOKIE, cookie);
      throw error;
    }
  });
  router.post("/logout", async (req, res) => {
    await auth.logout(refreshCookie(req));
    res.clearCookie(REFRESH_COOKIE, cookie).status(204).end();
  });
  router.post("/logout-all", requireUser, async (_req, res) => {
    await auth.logoutEverywhere(currentUser(res).id);
    res.clearCookie(REFRESH_COOKIE, cookie).status(204).end();
  });
  router.get("/me", requireUser, async (_req, res) => {
    res.json(await auth.currentUser(currentUser(res).id));
  });
  return router;
}

function refreshCookie(req: Request): string | undefined {
  return new RegExp(`(?:^|;\\s*)${REFRESH_COOKIE}=([^;]+)`).exec(req.get("cookie") ?? "")?.[1];
}
