import { Router } from "express";
import { currentUser } from "../../middleware/authenticate";
import { domainQuerySchema, urlParamsSchema } from "../urls/url.schemas";
import { analyticsQuerySchema } from "./analytics.schemas";
import type { AnalyticsService } from "./analytics.service";

export function analyticsRoutes(analytics: AnalyticsService): Router {
  const router = Router();
  router.get("/analytics", async (req, res) => {
    res.json(await analytics.overview(currentUser(res).id, analyticsQuerySchema.parse(req.query)));
  });
  router.get("/urls/:code/analytics", async (req, res) => {
    const { code } = urlParamsSchema.parse(req.params);
    const { domain } = domainQuerySchema.parse(req.query);
    res.json(await analytics.forUrl(currentUser(res).id, code, analyticsQuerySchema.parse(req.query), domain));
  });
  return router;
}
