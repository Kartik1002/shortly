import { type CustomDomainRepository, PLATFORM_DOMAIN_ID } from "@shortly/database";
import { TtlMap } from "../../shared/ttl-map";

export interface ResolvedDomain {
  id: string;
  /** null for the platform domain. */
  ownerId: string | null;
}

const CACHE_TTL_MS = 60_000;
const CACHE_MAX_ENTRIES = 10_000;

/** Turns a hostname into a domain. Unverified domains count as unknown. */
export class DomainResolver {
  // Hostnames rarely change. Without this, a cached redirect on a custom domain
  // would still need PostgreSQL. A change is visible after at most one minute.
  private readonly cache = new TtlMap<ResolvedDomain | null>(CACHE_TTL_MS, CACHE_MAX_ENTRIES);
  private readonly platformHostnames: ReadonlySet<string>;

  constructor(
    private readonly domains: Pick<CustomDomainRepository, "findByHostname">,
    platformHostnames: readonly string[],
  ) {
    this.platformHostnames = new Set(platformHostnames);
  }

  isPlatform(hostname: string): boolean {
    return this.platformHostnames.has(hostname.toLowerCase());
  }

  async resolve(hostname: string): Promise<ResolvedDomain | null> {
    const name = hostname.toLowerCase();
    if (this.isPlatform(name)) return { id: PLATFORM_DOMAIN_ID, ownerId: null };

    const cached = this.cache.get(name);
    if (cached !== undefined) return cached;

    const domain = await this.domains.findByHostname(name);
    const resolved = domain?.verifiedAt ? { id: domain.id, ownerId: domain.ownerId } : null;
    this.cache.set(name, resolved);
    return resolved;
  }
}
