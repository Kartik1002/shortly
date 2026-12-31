import { Router } from "express";
import { type ClickPublisher, createClickEvent } from "../clicks";
import type { RedirectService } from "./redirect.service";

/** Public hot path: no authentication, no body parsing, no waiting for analytics. */
export function redirectRoutes(redirects: RedirectService, clicks: ClickPublisher): Router {
  const router = Router();
  router.get("/:code", async (req, res) => {
    // Applies to 404 and 410 as well: browsers may otherwise cache a 410.
    res.set("Cache-Control", "no-store");
    const shortCode = req.params.code;
    const { domainId, destinationUrl, redirectStatus } = await redirects.resolve(req.hostname, shortCode);
    res.status(redirectStatus).set("Location", destinationUrl).end();

    // Express also routes HEAD requests here. Those are link checks, not visits.
    if (req.method !== "GET") return;
    clicks.publish(
      createClickEvent(
        { domainId, shortCode },
        { userAgent: req.get("user-agent"), referrer: req.get("referer") },
      ),
    );
  });
  return router;
}
