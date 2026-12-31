import { Router } from "express";
import { currentUser } from "../../middleware/authenticate";
import {
  createUrlSchema,
  domainQuerySchema,
  encodeCursor,
  idempotencyKeySchema,
  listUrlsSchema,
  updateUrlSchema,
  urlParamsSchema,
} from "./url.schemas";
import type { UrlService } from "./url.service";

/** Controllers: translate HTTP to service calls and back. No business rules. */
export function urlRoutes(urls: UrlService): Router {
  const router = Router();

  router.post("/", async (req, res) => {
    const key = idempotencyKeySchema.parse(req.get("idempotency-key"));
    const { url, replayed } = await urls.create(currentUser(res).id, createUrlSchema.parse(req.body), key);
    if (replayed) res.set("Idempotency-Replayed", "true");
    res.status(201).json(url);
  });

  router.get("/", async (req, res) => {
    const { items, nextCursor } = await urls.list(currentUser(res).id, listUrlsSchema.parse(req.query));
    res.json({ items, nextCursor: nextCursor && encodeCursor(nextCursor) });
  });

  router
    .route("/:code")
    .get(async (req, res) => {
      const { code } = urlParamsSchema.parse(req.params);
      const { domain } = domainQuerySchema.parse(req.query);
      res.json(await urls.get(currentUser(res).id, code, domain));
    })
    .patch(async (req, res) => {
      const { code } = urlParamsSchema.parse(req.params);
      const { domain } = domainQuerySchema.parse(req.query);
      res.json(await urls.update(currentUser(res).id, code, updateUrlSchema.parse(req.body), domain));
    })
    .delete(async (req, res) => {
      const { code } = urlParamsSchema.parse(req.params);
      const { domain } = domainQuerySchema.parse(req.query);
      await urls.delete(currentUser(res).id, code, domain);
      res.status(204).end();
    });

  return router;
}
