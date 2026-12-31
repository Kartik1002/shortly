import { createHash } from "node:crypto";
import {
  type CustomDomainRepository,
  type IdempotencyStore,
  isForeignKeyViolation,
  PLATFORM_DOMAIN_ID,
  type UrlCursor,
  type UrlKey,
  type UrlMapping,
  type UrlMappingChanges,
  type UrlMappingRepository,
} from "@shortly/database";
import { AppError, forbidden, unauthorized, urlGone, urlNotFound } from "../../shared/errors";
import { insertWithUniqueCode, ShortCodeExhaustedError, type ShortCodeGenerator } from "../short-code";
import type { DomainResolver } from "./domain-resolver";
import type { CreateUrlInput, ListUrlsInput, UpdateUrlInput } from "./url.schemas";

export interface UrlView {
  code: string;
  shortUrl: string;
  destinationUrl: string;
  status: UrlMapping["status"];
  redirectStatus: number;
  version: number;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

export interface UrlServiceDependencies {
  urls: UrlMappingRepository;
  idempotency: Pick<IdempotencyStore, "run">;
  domains: Pick<CustomDomainRepository, "findByIds">;
  domainResolver: DomainResolver;
  generator: ShortCodeGenerator;
  /** Called after every committed change. */
  invalidate(key: UrlKey, version: number): Promise<void>;
  publicBaseUrl: string;
}

export class UrlService {
  constructor(private readonly deps: UrlServiceDependencies) {}

  /** With a key, a repeated request returns the first result again. */
  async create(
    ownerId: string,
    input: CreateUrlInput,
    idempotencyKey?: string,
  ): Promise<{ url: UrlView; replayed: boolean }> {
    const domainId = await this.domainIdFor(input.domain, ownerId);
    if (this.deps.domainResolver.isPlatform(new URL(input.destinationUrl).hostname)) {
      throw redirectLoop();
    }

    const baseUrl =
      input.domain && domainId !== PLATFORM_DOMAIN_ID ? `https://${input.domain}` : this.deps.publicBaseUrl;
    const createWith = async (urls: UrlMappingRepository): Promise<UrlView> => {
      const insert = (shortCode: string) =>
        urls.insertIfAbsent({
          domainId,
          shortCode,
          ownerId,
          destinationUrl: input.destinationUrl,
          redirectStatus: input.redirectStatus,
          expiresAt: input.expiresAt,
        });
      const url = await (input.alias
        ? insert(input.alias)
        : insertWithUniqueCode(this.deps.generator, insert));
      if (!url) throw new AppError(409, "ALIAS_TAKEN", "This alias is already in use");
      return toView(url, baseUrl);
    };

    const { url, replayed } = await (idempotencyKey
      ? this.createOnce(ownerId, input, idempotencyKey, createWith)
      : createWith(this.deps.urls).then((url) => ({ url, replayed: false }))
    ).catch(translateInsertError);

    // The code may be cached as "missing" from an earlier visit.
    if (!replayed) await this.deps.invalidate({ domainId, shortCode: url.code }, url.version);
    return { url, replayed };
  }

  private async createOnce(
    ownerId: string,
    input: CreateUrlInput,
    key: string,
    work: (urls: UrlMappingRepository) => Promise<UrlView>,
  ): Promise<{ url: UrlView; replayed: boolean }> {
    const requestHash = new Uint8Array(createHash("sha256").update(JSON.stringify(input)).digest());
    const expiresAt = new Date(Date.now() + IDEMPOTENCY_TTL_MS);
    const result = await this.deps.idempotency.run({ ownerId, key, requestHash, expiresAt }, work);
    if (result.outcome === "mismatch") {
      throw new AppError(422, "IDEMPOTENCY_KEY_REUSED", "This key was used for a different request");
    }
    return { url: result.body, replayed: result.outcome === "replayed" };
  }

  /** The key of a link the caller owns, even if it was deleted. */
  async ownedKey(ownerId: string, code: string, domain?: string): Promise<UrlKey> {
    const { domainId, shortCode } = await this.findOwned(ownerId, code, domain, { allowDeleted: true });
    return { domainId, shortCode };
  }

  async get(ownerId: string, code: string, domain?: string): Promise<UrlView> {
    return this.view(await this.findOwned(ownerId, code, domain));
  }

  async list(
    ownerId: string,
    { limit, cursor }: ListUrlsInput,
  ): Promise<{ items: UrlView[]; nextCursor: UrlCursor | null }> {
    const page = await this.deps.urls.listByOwner(ownerId, limit, cursor);
    return { items: await this.views(page.items), nextCursor: page.nextCursor };
  }

  async update(ownerId: string, code: string, input: UpdateUrlInput, domain?: string): Promise<UrlView> {
    const current = await this.findOwned(ownerId, code, domain);
    const { version = current.version, ...requested } = input;
    if (
      requested.destinationUrl &&
      this.deps.domainResolver.isPlatform(new URL(requested.destinationUrl).hostname)
    ) {
      throw redirectLoop();
    }

    const changes = withoutUndefined(requested) as UrlMappingChanges;
    const isExpired =
      current.status === "EXPIRED" ||
      (current.expiresAt !== null && current.expiresAt.getTime() <= Date.now());
    if (changes.status === "ACTIVE" && isExpired && changes.expiresAt === undefined) {
      throw new AppError(409, "URL_EXPIRED", "Set a new expiresAt to reactivate an expired URL");
    }
    // A new expiry date revives a URL that the expiry job had closed.
    if (current.status === "EXPIRED" && changes.expiresAt !== undefined) changes.status ??= "ACTIVE";

    return this.view(await this.applyChanges(ownerId, current, version, changes));
  }

  /** Logical and repeatable: deleting twice succeeds. The code is never reused. */
  async delete(ownerId: string, code: string, domain?: string): Promise<void> {
    const current = await this.findOwned(ownerId, code, domain, { allowDeleted: true });
    if (current.status === "DELETED") return;
    await this.applyChanges(ownerId, current, current.version, { status: "DELETED" });
  }

  /**
   * One UPDATE statement checks owner and version and writes the change, so no
   * explicit transaction is needed between the earlier read and this write.
   */
  private async applyChanges(
    ownerId: string,
    current: UrlMapping,
    expectedVersion: number,
    changes: UrlMappingChanges,
  ): Promise<UrlMapping> {
    const updated = await this.deps.urls.update(current, ownerId, expectedVersion, changes);
    if (!updated) {
      throw new AppError(409, "VERSION_CONFLICT", "This URL was changed. Reload it and try again");
    }
    await this.deps.invalidate(updated, updated.version);
    return updated;
  }

  private async findOwned(
    ownerId: string,
    shortCode: string,
    domain: string | undefined,
    { allowDeleted = false } = {},
  ): Promise<UrlMapping> {
    const resolved = domain
      ? await this.deps.domainResolver.resolve(domain)
      : { id: PLATFORM_DOMAIN_ID };
    const url = resolved && (await this.deps.urls.findByKey({ domainId: resolved.id, shortCode }));
    if (!url) throw urlNotFound();
    if (url.ownerId !== ownerId) throw forbidden();
    if (url.status === "DELETED" && !allowDeleted) throw urlGone();
    return url;
  }

  private async domainIdFor(hostname: string | undefined, ownerId: string): Promise<string> {
    if (!hostname) return PLATFORM_DOMAIN_ID;
    const domain = await this.deps.domainResolver.resolve(hostname);
    if (!domain) throw new AppError(404, "DOMAIN_NOT_FOUND", "Domain not found or not verified");
    if (domain.ownerId !== null && domain.ownerId !== ownerId) throw forbidden();
    return domain.id;
  }

  private async view(url: UrlMapping): Promise<UrlView> {
    const [view] = await this.views([url]);
    if (!view) throw new Error("Expected one URL view");
    return view;
  }

  /** Loads all hostnames in one query, not one query per URL. */
  private async views(urls: UrlMapping[]): Promise<UrlView[]> {
    const customIds = new Set(urls.map((url) => url.domainId));
    customIds.delete(PLATFORM_DOMAIN_ID);
    const domains = customIds.size > 0 ? await this.deps.domains.findByIds([...customIds]) : [];
    const baseUrls = new Map(domains.map(({ id, hostname }) => [id, `https://${hostname}`]));
    baseUrls.set(PLATFORM_DOMAIN_ID, this.deps.publicBaseUrl);

    return urls.map((url) => toView(url, baseUrls.get(url.domainId)));
  }
}

const toView = (url: UrlMapping, baseUrl: string | undefined): UrlView => ({
  code: url.shortCode,
  shortUrl: new URL(url.shortCode, baseUrl).href,
  destinationUrl: url.destinationUrl,
  status: url.status,
  redirectStatus: url.redirectStatus,
  version: url.version,
  expiresAt: url.expiresAt,
  createdAt: url.createdAt,
  updatedAt: url.updatedAt,
});

const redirectLoop = () =>
  new AppError(400, "REDIRECT_LOOP", "The destination must not be a Shortly link");

function translateInsertError(error: unknown): never {
  if (error instanceof ShortCodeExhaustedError) {
    throw new AppError(503, "NO_CODE_AVAILABLE", "Could not create a short code. Please try again");
  }
  // Foreign key violation: the token is valid but its user no longer exists.
  if (isForeignKeyViolation(error)) throw unauthorized();
  throw error;
}

function withoutUndefined(value: object): object {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
}
