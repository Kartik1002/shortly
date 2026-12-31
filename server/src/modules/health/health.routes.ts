import { Router } from "express";

export interface HealthChecks {
  checkDatabase(): Promise<unknown>;
  isDraining(): boolean;
}

export function healthRoutes({ checkDatabase, isDraining }: HealthChecks): Router {
  const router = Router();
  /** Is the process alive? No dependencies: restarting us cannot fix PostgreSQL. */
  router.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  /** Should we receive traffic? Redis is left out: the service works without it. */
  router.get("/ready", async (req, res) => {
    if (isDraining()) return void res.status(503).json({ status: "shutting down" });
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
