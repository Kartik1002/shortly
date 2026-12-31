export const number = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 0 });
export const compact = (value: number) =>
  value < 10_000 ? number(value) : value.toLocaleString("en", { notation: "compact", maximumFractionDigits: 1 });
export const percent = (share: number) =>
  share.toLocaleString("en", { style: "percent", maximumFractionDigits: share > 0 && share < 0.1 ? 1 : 0 });
export const dateTime = (iso: string) =>
  new Date(iso).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
/** For days like 2026-03-01, which must not shift with the viewer's time zone. */
export const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });
export const withoutProtocol = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** Local time in the format of <input type="datetime-local">. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
