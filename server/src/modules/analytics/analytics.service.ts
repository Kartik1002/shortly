import type { AnalyticsRepository, AnalyticsScope } from "@shortly/database";
import type { UrlService } from "../urls/url.service";
import type { AnalyticsQuery } from "./analytics.schemas";

const TOP = 10;

export class AnalyticsService {
  constructor(
    private readonly analytics: AnalyticsRepository,
    private readonly urls: Pick<UrlService, "ownedKey">,
    private readonly publicBaseUrl: string,
  ) {}

  /** One link. Throws 403 or 404 unless the caller owns it. */
  async forUrl(ownerId: string, code: string, query: AnalyticsQuery, domain?: string) {
    const key = await this.urls.ownedKey(ownerId, code, domain);
    return { code, ...(await this.report({ ownerId, key }, query)) };
  }

  /** All links of the caller. */
  async overview(ownerId: string, query: AnalyticsQuery) {
    const [report, top] = await Promise.all([
      this.report({ ownerId }, query),
      this.analytics.topUrls(ownerId, query, TOP),
    ]);
    const topUrls = top.map(({ code, hostname, destinationUrl, clicks }) => ({
      code,
      domain: hostname,
      shortUrl: new URL(code, hostname ? `https://${hostname}` : this.publicBaseUrl).href,
      destinationUrl,
      clicks,
    }));
    return { ...report, topUrls };
  }

  private async report(scope: AnalyticsScope, query: AnalyticsQuery) {
    const [series, devices, referrers] = await Promise.all([
      this.analytics.clicksByInterval(scope, query, query.interval),
      this.analytics.clicksByDimension(scope, query, "device", TOP),
      this.analytics.clicksByDimension(scope, query, "referrer", TOP),
    ]);
    const totalClicks = series.reduce((sum, { clicks }) => sum + clicks, 0);
    return { ...query, totalClicks, series, devices, referrers };
  }
}
