import { z } from "zod";

const MAX_URL_LENGTH = 2048;
/** Paths used by the server or by the website, which can share one domain. */
const RESERVED_ALIASES = new Set([
  "api", "health", "ready", "docs", "admin", "static",
  "login", "register", "links", "analytics", "scale-lab",
]);

export const shortCodeSchema = z
  .string()
  .regex(/^[0-9A-Za-z_-]{3,32}$/, "Use 3 to 32 letters, digits, hyphens or underscores");

/** Accepts only http(s) and returns the normalized URL. */
const destinationUrlSchema = z
  .string()
  .trim()
  .max(MAX_URL_LENGTH)
  .transform((value, ctx) => {
    const url = URL.canParse(value) ? new URL(value) : undefined;
    if (!url || !["http:", "https:"].includes(url.protocol)) {
      ctx.addIssue({ code: "custom", message: "Must be a valid http or https URL" });
      return z.NEVER;
    }
    // https://bank.com@evil.com/ goes to evil.com but looks like bank.com.
    if (url.username || url.password) {
      ctx.addIssue({ code: "custom", message: "Must not contain a username or password" });
      return z.NEVER;
    }
    // Normalizing can lengthen a URL, for example by encoding spaces.
    if (url.href.length > MAX_URL_LENGTH) {
      ctx.addIssue({ code: "custom", message: `Must be at most ${MAX_URL_LENGTH} characters` });
      return z.NEVER;
    }
    return url.href;
  });

const futureDateSchema = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .refine((date) => date.getTime() > Date.now(), "Must be in the future");

const redirectStatusSchema = z.union([z.literal(302), z.literal(307)]);
const hostnameSchema = z.hostname().max(253).toLowerCase();

export const createUrlSchema = z.strictObject({
  destinationUrl: destinationUrlSchema,
  alias: shortCodeSchema
    .refine((alias) => !RESERVED_ALIASES.has(alias.toLowerCase()), "This alias is reserved")
    .optional(),
  domain: hostnameSchema.optional(),
  redirectStatus: redirectStatusSchema.default(302),
  expiresAt: futureDateSchema.nullish().transform((value) => value ?? null),
});

export const updateUrlSchema = z
  .strictObject({
    destinationUrl: destinationUrlSchema.optional(),
    status: z.enum(["ACTIVE", "DISABLED"]).optional(),
    redirectStatus: redirectStatusSchema.optional(),
    expiresAt: futureDateSchema.nullable().optional(),
    /** The version the client last saw. Protects against lost updates. */
    version: z.int().positive().optional(),
  })
  .refine(
    ({ version: _version, ...changes }) => Object.values(changes).some((v) => v !== undefined),
    "Provide at least one field to change",
  );

export const idempotencyKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{1,255}$/, "Idempotency-Key must be 1 to 255 visible ASCII characters")
  .optional();

export const urlParamsSchema = z.object({ code: shortCodeSchema });
export const domainQuerySchema = z.object({ domain: hostnameSchema.optional() });

const cursorSchema = z
  .string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    } catch {
      ctx.addIssue({ code: "custom", message: "Invalid cursor" });
      return z.NEVER;
    }
  })
  .pipe(z.tuple([z.iso.datetime(), z.uuid(), shortCodeSchema], "Invalid cursor"))
  .transform(([createdAt, domainId, shortCode]) => ({
    createdAt: new Date(createdAt),
    domainId,
    shortCode,
  }));

export const listUrlsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: cursorSchema.optional(),
});

export function encodeCursor(cursor: { createdAt: Date; domainId: string; shortCode: string }): string {
  const position = [cursor.createdAt.toISOString(), cursor.domainId, cursor.shortCode];
  return Buffer.from(JSON.stringify(position)).toString("base64url");
}

export type CreateUrlInput = z.output<typeof createUrlSchema>;
export type UpdateUrlInput = z.output<typeof updateUrlSchema>;
export type ListUrlsInput = z.output<typeof listUrlsSchema>;
