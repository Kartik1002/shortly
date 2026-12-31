import type {
  CustomDomain,
  Session,
  UrlMapping,
  User,
} from "../generated/prisma/client";

export type { CustomDomain, Session, UrlMapping, User };

export interface UrlKey {
  domainId: string;
  shortCode: string;
}

export interface NewUrlMapping extends UrlKey {
  ownerId: string;
  destinationUrl: string;
  redirectStatus?: number;
  expiresAt?: Date | null;
}

/** Only the columns a redirect needs. */
export type RedirectTarget = Pick<
  UrlMapping,
  "destinationUrl" | "redirectStatus" | "status" | "expiresAt" | "version"
>;

export type UrlMappingChanges = Partial<
  Pick<UrlMapping, "destinationUrl" | "status" | "redirectStatus" | "expiresAt">
>;

/** Position of the last row on the previous page. */
export interface UrlCursor extends UrlKey {
  createdAt: Date;
}

export interface UrlPage {
  items: UrlMapping[];
  nextCursor: UrlCursor | null;
}

export interface UrlMappingRepository {
  /** Returns null if the code is already taken on this domain. */
  insertIfAbsent(mapping: NewUrlMapping): Promise<UrlMapping | null>;
  findByKey(key: UrlKey): Promise<UrlMapping | null>;
  findRedirectTarget(key: UrlKey): Promise<RedirectTarget | null>;
  /** Newest first. Excludes deleted URLs. */
  listByOwner(ownerId: string, limit: number, cursor?: UrlCursor): Promise<UrlPage>;
  /** Returns null if the URL is missing, not owned, deleted, or its version changed. */
  update(
    key: UrlKey,
    ownerId: string,
    expectedVersion: number,
    changes: UrlMappingChanges,
  ): Promise<UrlMapping | null>;
  /** Marks up to `limit` overdue URLs as EXPIRED and returns their keys. */
  markExpired(now: Date, limit: number): Promise<UrlKey[]>;
}

export interface CustomDomainRepository {
  create(domain: { ownerId: string; hostname: string }): Promise<CustomDomain>;
  findByHostname(hostname: string): Promise<CustomDomain | null>;
  findByIds(ids: string[]): Promise<CustomDomain[]>;
  listByOwner(ownerId: string): Promise<CustomDomain[]>;
}

export interface UserRepository {
  /** Returns null if the email is already registered. */
  create(user: { email: string; passwordHash: string }): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
}

export type SessionUser = Pick<User, "id" | "email" | "plan">;

export interface SessionRepository {
  create(session: { id: string; userId: string; tokenHash: Uint8Array; expiresAt: Date }): Promise<void>;
  /** Swaps the token hash if `currentHash` is still valid. Otherwise returns null. */
  rotate(id: string, currentHash: Uint8Array, nextHash: Uint8Array): Promise<SessionUser | null>;
  find(id: string): Promise<Session | null>;
  revoke(id: string): Promise<void>;
  revokeAll(userId: string): Promise<void>;
  deleteExpired(now: Date): Promise<number>;
}

export interface NewClickEvent extends UrlKey {
  id: string;
  occurredAt: Date;
  referrer: string | null;
  deviceType: string;
}

export interface ClickEventRepository {
  /**
   * Stores events and adds them to the daily totals in one atomic statement.
   * Events that are already stored are ignored. Returns the number of new ones.
   */
  record(events: readonly NewClickEvent[]): Promise<number>;
}

/** All links of one owner, or a single link of that owner. */
export interface AnalyticsScope {
  ownerId: string;
  key?: UrlKey;
}
/** Inclusive UTC days, formatted YYYY-MM-DD. */
export interface DateRange {
  from: string;
  to: string;
}
export type AnalyticsInterval = "day" | "week" | "month";

export interface AnalyticsRepository {
  /** Every interval in the range, including those without clicks. */
  clicksByInterval(
    scope: AnalyticsScope,
    range: DateRange,
    interval: AnalyticsInterval,
  ): Promise<Array<{ start: string; clicks: number }>>;
  clicksByDimension(
    scope: AnalyticsScope,
    range: DateRange,
    dimension: "device" | "referrer",
    limit: number,
  ): Promise<Array<{ value: string; clicks: number }>>;
  topUrls(
    ownerId: string,
    range: DateRange,
    limit: number,
  ): Promise<Array<{ code: string; hostname: string | null; destinationUrl: string; clicks: number }>>;
}

export interface IdempotencyClaim {
  ownerId: string;
  key: string;
  /** SHA-256 of the request. */
  requestHash: Uint8Array;
  expiresAt: Date;
}
export type IdempotencyResult<T> =
  | { outcome: "created"; body: T }
  | { outcome: "replayed"; body: T }
  | { outcome: "mismatch" };

export interface IdempotencyStore {
  /**
   * Runs `work` at most once per key. The key, the work and the saved response
   * commit together, so a failure leaves no trace and can be retried.
   */
  run<T>(
    claim: IdempotencyClaim,
    work: (urls: UrlMappingRepository) => Promise<T>,
  ): Promise<IdempotencyResult<T>>;
  deleteExpired(now: Date): Promise<number>;
}
