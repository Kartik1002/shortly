import { Router } from "express";
import { currentUserId } from "../../middleware/authenticate";
import {
  createUrlSchema,
  domainQuerySchema,
  encodeCursor,
  listUrlsSchema,
  updateUrlSchema,
  urlParamsSchema,
} from "./url.schemas";
import type { UrlService } from "./url.service";

/** Controllers: translate HTTP to service calls and back. No business rules. */
export function urlRoutes(urls: UrlService): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    const url = await urls.create(currentUserId(res), createUrlSchema.parse(req.body));
    res.status(201).json(url);
  });

  router.get("/", async (req, res) => {
    const { items, nextCursor } = await urls.list(currentUserId(res), listUrlsSchema.parse(req.query));
    res.json({ items, nextCursor: nextCursor && encodeCursor(nextCursor) });
  });

  router
    .route("/:code")
    .get(async (req, res) => {
      const { code } = urlParamsSchema.parse(req.params);
      const { domain } = domainQuerySchema.parse(req.query);
      res.json(await urls.get(currentUserId(res), code, domain));
    })
    .patch(async (req, res) => {
      const { code } = urlParamsSchema.parse(req.params);
      const { domain } = domainQuerySchema.parse(req.query);
      res.json(await urls.update(currentUserId(res), code, updateUrlSchema.parse(req.body), domain));
    })
    .delete(async (req, res) => {
      const { code } = urlParamsSchema.parse(req.params);
      const { domain } = domainQuerySchema.parse(req.query);
      await urls.delete(currentUserId(res), code, domain);
      res.status(204).end();
    });

  return router;
}
