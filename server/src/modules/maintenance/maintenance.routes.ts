import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import { unauthorized } from "../../shared/errors";

/** Called once a day by the host's scheduler, which sends the secret. */
export function maintenanceRoutes(secret: string, run: () => Promise<object>): Router {
  const expected = hash(`Bearer ${secret}`);
  const router = Router();
  router.get("/api/cron/maintenance", async (req, res) => {
    if (!timingSafeEqual(hash(req.get("authorization") ?? ""), expected)) throw unauthorized();
    res.set("Cache-Control", "no-store").json(await run());
  });
  return router;
}

/** Equal lengths, so the comparison takes the same time for every guess. */
const hash = (value: string) => createHash("sha256").update(value).digest();
