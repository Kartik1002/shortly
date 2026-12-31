import { Router } from "express";
import type { RedirectService } from "./redirect.service";

/** Public hot path: no authentication, no body parsing, no analytics work. */
export function redirectRoutes(redirects: RedirectService): Router {
  const router = Router();
  router.get("/:code", async (req, res) => {
    // Applies to 404 and 410 as well: browsers may otherwise cache a 410.
    res.set("Cache-Control", "no-store");
    const { destinationUrl, redirectStatus } = await redirects.resolve(req.hostname, req.params.code);
    res.status(redirectStatus).set("Location", destinationUrl).end();
  });
  return router;
}
