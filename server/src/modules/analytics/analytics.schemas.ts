import { z } from "zod";

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const utcDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Inclusive UTC days. Default: the last 30 days, including today. */
export const analyticsQuerySchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    interval: z.enum(["day", "week", "month"]).default("day"),
  })
  .transform(({ from, to = utcDay(Date.now()), interval }) => ({
    from: from ?? utcDay(Date.parse(to) - 29 * DAY_MS),
    to,
    interval,
  }))
  .refine(({ from, to }) => from <= to, "from must not be after to")
  .refine(
    ({ from, to }) => (Date.parse(to) - Date.parse(from)) / DAY_MS < MAX_DAYS,
    `The range must be at most ${MAX_DAYS} days`,
  );

export type AnalyticsQuery = z.output<typeof analyticsQuerySchema>;
