import { Router } from "express";

export function healthRoutes(checkDatabase: () => Promise<unknown>): Router {
  const router = Router();
  router.get("/live", (_req, res) => {
    res.json({ status: "ok" });
  });
  // Redis is left out on purpose: the service still works without it.
  router.get("/ready", async (req, res) => {
    try {
      await checkDatabase();
      res.json({ status: "ok" });
    } catch (error) {
      req.log.error({ err: error }, "Database is not reachable");
      res.status(503).json({ status: "unavailable" });
    }
  });
  return router;
}
