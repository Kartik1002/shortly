import type {
  ClickEvent,
  CustomDomain,
  IdempotencyKey,
  UrlAnalytics,
  UrlMapping,
  User,
} from "../generated/prisma/client";

export type { ClickEvent, CustomDomain, IdempotencyKey, UrlAnalytics, UrlMapping, User };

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

// Implemented together with the feature that first needs them.

export interface UserRepository {
  create(user: { email: string; passwordHash: string }): Promise<User>;
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
}

export interface CustomDomainRepository {
  create(domain: { ownerId: string; hostname: string }): Promise<CustomDomain>;
  findByHostname(hostname: string): Promise<CustomDomain | null>;
  findByIds(ids: string[]): Promise<CustomDomain[]>;
  listByOwner(ownerId: string): Promise<CustomDomain[]>;
}

export interface ClickEventRepository {
  /** Skips events already stored and returns only the new ones. */
  insertNew(events: ClickEvent[]): Promise<ClickEvent[]>;
}

export interface UrlAnalyticsRepository {
  /** Adds to existing daily totals. */
  increment(rows: Array<UrlKey & { date: Date; clicks: bigint }>): Promise<void>;
  /** Both dates are inclusive UTC days. */
  findDaily(key: UrlKey, from: Date, to: Date): Promise<UrlAnalytics[]>;
}

export interface IdempotencyKeyRepository {
  /** Returns false if the owner already used this key. */
  claim(entry: {
    ownerId: string;
    key: string;
    requestHash: Uint8Array;
    expiresAt: Date;
  }): Promise<boolean>;
  find(ownerId: string, key: string): Promise<IdempotencyKey | null>;
  saveResponse(ownerId: string, key: string, status: number, body: unknown): Promise<void>;
  deleteExpired(now: Date): Promise<number>;
}
