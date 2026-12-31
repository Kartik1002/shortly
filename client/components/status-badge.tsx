import type { ShortUrl } from "@/lib/api";

export function StatusBadge({ url }: { url: ShortUrl }) {
  // The stored status changes a little later than the real expiry.
  const expired = url.status === "EXPIRED" || (url.expiresAt !== null && Date.parse(url.expiresAt) <= Date.now());
  const text = expired ? "Expired" : url.status === "DISABLED" ? "Paused" : null;
  return text && <span className="badge">{text}</span>;
}
