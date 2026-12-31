import { randomBytes } from "node:crypto";
import { z } from "zod";

export const CLICK_STREAM = "clicks";
export const DEAD_LETTER_STREAM = "clicks:dead";
export const CLICK_GROUP = "analytics";

/** The message format between the redirect API and the worker. */
export const clickEventSchema = z.object({
  id: z.uuid(),
  domainId: z.uuid(),
  shortCode: z.string().min(3).max(32),
  occurredAt: z.iso.datetime(),
  /** Hostname only. */
  referrer: z.string().max(253).nullable(),
  deviceType: z.enum(["desktop", "mobile", "tablet", "bot", "unknown"]),
});
export type ClickEvent = z.infer<typeof clickEventSchema>;

/**
 * Builds an event without personal data: no IP address, no full user agent
 * and no full referrer URL, which can contain search terms or tokens.
 */
export function createClickEvent(
  link: { domainId: string; shortCode: string },
  request: { userAgent: string | undefined; referrer: string | undefined },
): ClickEvent {
  return {
    id: uuidV7(),
    domainId: link.domainId,
    shortCode: link.shortCode,
    occurredAt: new Date().toISOString(),
    referrer: referrerHost(request.referrer),
    deviceType: deviceType(request.userAgent),
  };
}

function referrerHost(referrer: string | undefined): string | null {
  if (!referrer || !URL.canParse(referrer)) return null;
  const { protocol, hostname } = new URL(referrer);
  return /^https?:$/.test(protocol) && hostname.length <= 253 ? hostname.replace(/^www\./, "") : null;
}

/** A rough guess. Clients can send any user agent they like. */
export function deviceType(userAgent = ""): ClickEvent["deviceType"] {
  if (/bot|crawl|spider|slurp|preview|facebookexternalhit|curl|wget/i.test(userAgent)) return "bot";
  if (/ipad|tablet|android(?!.*mobile)/i.test(userAgent)) return "tablet";
  if (/mobi|iphone|android/i.test(userAgent)) return "mobile";
  if (/windows|macintosh|x11|linux|cros/i.test(userAgent)) return "desktop";
  return "unknown";
}

/** Starts with the time, so new rows go to the end of the primary-key index. */
function uuidV7(): string {
  const bytes = randomBytes(16);
  bytes.writeUIntBE(Date.now(), 0, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}
