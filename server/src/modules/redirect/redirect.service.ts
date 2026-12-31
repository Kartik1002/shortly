import { urlGone, urlNotFound } from "../../shared/errors";
import type { CachedUrlLookup } from "../url-cache";
import type { DomainResolver } from "../urls/domain-resolver";
import { shortCodeSchema } from "../urls/url.schemas";

export class RedirectService {
  constructor(
    private readonly domains: DomainResolver,
    private readonly urls: CachedUrlLookup,
  ) {}

  async resolve(
    hostname: string,
    shortCode: string,
  ): Promise<{ domainId: string; destinationUrl: string; redirectStatus: number }> {
    // Paths that cannot be a code never reach Redis or PostgreSQL.
    if (!shortCodeSchema.safeParse(shortCode).success) throw urlNotFound();

    const domain = await this.domains.resolve(hostname);
    const url = domain && (await this.urls.find({ domainId: domain.id, shortCode }));

    // A disabled URL can come back, so it is "not found" rather than "gone".
    if (!domain || !url || url.status === "DISABLED") throw urlNotFound();
    if (url.status !== "ACTIVE") throw urlGone();
    // The expiry job runs late and cached entries keep their old status.
    if (url.expiresAt !== null && url.expiresAt <= Date.now()) throw urlGone();
    return { ...url, domainId: domain.id };
  }
}
