/** The only file that talks to the Express API. */

export interface User {
  id: string;
  email: string;
  plan: "FREE" | "PRO";
}
export interface ShortUrl {
  code: string;
  shortUrl: string;
  destinationUrl: string;
  status: "ACTIVE" | "DISABLED" | "EXPIRED" | "DELETED";
  redirectStatus: 302 | 307;
  version: number;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface Analytics {
  from: string;
  to: string;
  totalClicks: number;
  series: Array<{ start: string; clicks: number }>;
  devices: Array<{ value: string; clicks: number }>;
  referrers: Array<{ value: string; clicks: number }>;
}
export interface Overview extends Analytics {
  topUrls: Array<{ code: string; shortUrl: string; destinationUrl: string; clicks: number }>;
}
export interface NewUrl {
  destinationUrl: string;
  alias?: string;
  redirectStatus: 302 | 307;
  expiresAt?: string;
}
export type UrlChanges = Partial<Pick<ShortUrl, "destinationUrl" | "redirectStatus" | "expiresAt" | "version">> & {
  status?: "ACTIVE" | "DISABLED";
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Messages per form field. */
    readonly fields: Record<string, string[] | undefined> = {},
  ) {
    super(message);
  }
}

interface Session {
  accessToken: string;
  user: User;
}

// Kept in memory only. A script injected into the page could read localStorage.
let accessToken: string | null = null;
let onSignedOut: () => void = () => undefined;
export const setSignedOutHandler = (handler: () => void) => void (onSignedOut = handler);

/** Not a secret. It only tells us whether asking for a refresh makes sense. */
const HINT = "shortly:signed-in";

async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Could not reach Shortly. Check your connection and try again.");
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null);
  if (response.ok) return body as T;
  const error = body?.error;
  const wait = response.headers.get("retry-after");
  throw new ApiError(
    response.status,
    error?.code ?? "UNKNOWN",
    response.status === 429 && wait
      ? `Too many requests. Try again in ${wait} seconds.`
      : (error?.message ?? "Something went wrong. Please try again."),
    error?.details?.fieldErrors,
  );
}

function startSession(session: Session): User {
  accessToken = session.accessToken;
  localStorage.setItem(HINT, "1");
  return session.user;
}
function endSession(): void {
  accessToken = null;
  localStorage.removeItem(HINT);
}

let refreshing: Promise<User | null> | null = null;

/** Gets a new access token. Returns null if the login has ended. */
export function refreshSession(): Promise<User | null> {
  if (!localStorage.getItem(HINT)) return Promise.resolve(null);
  const attempt = async () => startSession(await send<Session>("/auth/refresh", { method: "POST" }));
  const run = async (): Promise<User | null> => {
    try {
      return await attempt().catch(async (error: unknown) => {
        // Another request used the token first. The browser has the new cookie by now.
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        await new Promise((resolve) => setTimeout(resolve, 300));
        return attempt();
      });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
      endSession();
      return null;
    }
  };
  // One refresh at a time in this tab, and through the lock also across tabs.
  if (refreshing) return refreshing;
  const started = async () => (navigator.locks ? navigator.locks.request("shortly:refresh", run) : run());
  refreshing = started().finally(() => (refreshing = null));
  return refreshing;
}

/** Sends an authenticated request and renews an expired access token once. */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  try {
    return await send<T>(path, init);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 401)) throw error;
    if (!(await refreshSession())) {
      onSignedOut();
      throw error;
    }
    return send<T>(path, init);
  }
}

const json = (method: string, body: object): RequestInit => ({ method, body: JSON.stringify(body) });
const link = (code: string) => `/urls/${encodeURIComponent(code)}`;

export const api = {
  register: async (email: string, password: string) =>
    startSession(await send<Session>("/auth/register", json("POST", { email, password }))),
  login: async (email: string, password: string) =>
    startSession(await send<Session>("/auth/login", json("POST", { email, password }))),
  logout: async () => {
    await send("/auth/logout", { method: "POST" });
    endSession();
  },
  listUrls: (cursor?: string) =>
    call<{ items: ShortUrl[]; nextCursor: string | null }>(`/urls?limit=20${cursor ? `&cursor=${cursor}` : ""}`),
  createUrl: (input: NewUrl, idempotencyKey: string) =>
    call<ShortUrl>("/urls", { ...json("POST", input), headers: { "Idempotency-Key": idempotencyKey } }),
  getUrl: (code: string) => call<ShortUrl>(link(code)),
  updateUrl: (code: string, changes: UrlChanges) => call<ShortUrl>(link(code), json("PATCH", changes)),
  deleteUrl: (code: string) => call<void>(link(code), { method: "DELETE" }),
  overview: (from: string, to: string) => call<Overview>(`/analytics?from=${from}&to=${to}`),
  urlAnalytics: (code: string, from: string, to: string) =>
    call<Analytics>(`${link(code)}/analytics?from=${from}&to=${to}`),
};
