import {
  createDatabase,
  type DatabaseOptions,
  PrismaAnalyticsRepository,
  PrismaClickEventRepository,
  PrismaCustomDomainRepository,
  PrismaIdempotencyStore,
  PrismaSessionRepository,
  PrismaUrlMappingRepository,
  PrismaUserRepository,
} from "@shortly/database";
import cors from "cors";
import express, { type Express } from "express";
import helmet from "helmet";
import { type Logger, pino } from "pino";
import { pinoHttp } from "pino-http";
import type { Config } from "./config/env";
import { identify, requireUser } from "./middleware/authenticate";
import { errorHandler, notFoundHandler } from "./middleware/error-handler";
import { apiRateLimit, passwordLimitByEmail, passwordLimitByIp } from "./middleware/rate-limit";
import { requestId } from "./middleware/request-id";
import { analyticsRoutes } from "./modules/analytics/analytics.routes";
import { AnalyticsService } from "./modules/analytics/analytics.service";
import { authRoutes } from "./modules/auth/auth.routes";
import { AuthService } from "./modules/auth/auth.service";
import {
  BackgroundClicks,
  ClickWorker,
  noClickPublisher,
  RedisClickPublisher,
  type RunInBackground,
} from "./modules/clicks";
import { healthRoutes } from "./modules/health/health.routes";
import { cleanUp } from "./modules/maintenance/clean-up";
import { maintenanceRoutes } from "./modules/maintenance/maintenance.routes";
import { MemoryRateLimiter, RedisRateLimiter } from "./modules/rate-limit/rate-limiter";
import { redirectRoutes } from "./modules/redirect/redirect.routes";
import { RedirectService } from "./modules/redirect/redirect.service";
import { SecureRandomBase62Generator } from "./modules/short-code";
import { CachedUrlLookup, noUrlCache, RedisUrlCache } from "./modules/url-cache";
import { DomainResolver } from "./modules/urls/domain-resolver";
import { urlRoutes } from "./modules/urls/url.routes";
import { UrlService } from "./modules/urls/url.service";
import { createBackgroundRedis, createCacheRedis } from "./shared/redis";

export interface Application {
  http: Express;
  logger: Logger;
  /** Makes /ready fail, so load balancers stop sending new requests. */
  drain(): void;
  close(): Promise<void>;
}

export interface ApplicationOptions extends Pick<DatabaseOptions, "onPool"> {
  /** Set on hosts without a permanent worker. The API then stores clicks itself. */
  runInBackground?: RunInBackground;
}

/** Wires everything together. This is the only place that knows all modules. */
export function createApplication(
  config: Config,
  { runInBackground, ...databaseOptions }: ApplicationOptions = {},
): Application {
  const logger = pino({ level: config.LOG_LEVEL });
  const db = createDatabase({
    connectionString: config.DATABASE_URL,
    poolMax: config.DATABASE_POOL_MAX,
    ...databaseOptions,
  });
  const urls = new PrismaUrlMappingRepository(db);
  const domains = new PrismaCustomDomainRepository(db);
  const domainResolver = new DomainResolver(domains, config.PLATFORM_HOSTNAMES);

  // Redis is optional. Every use of it below has a fallback.
  const redis = config.REDIS_URL
    ? createCacheRedis(config.REDIS_URL, config.REDIS_TIMEOUT_MS, logger, Boolean(runInBackground))
    : undefined;
  const onRedisError = (operation: string) => (err: unknown) =>
    logger.debug({ err, operation }, "Redis operation failed");
  const cache = redis && config.URL_CACHE_ENABLED
    ? new RedisUrlCache(redis, {
        ttlSeconds: config.CACHE_TTL_SECONDS,
        negativeTtlSeconds: config.CACHE_NEGATIVE_TTL_SECONDS,
        onError: (err, operation) => onRedisError(operation)(err),
      })
    : noUrlCache;
  const backgroundRedis = config.REDIS_URL && runInBackground
    ? createBackgroundRedis(config.REDIS_URL, logger)
    : undefined;
  const backgroundClicks = backgroundRedis && runInBackground
    ? new BackgroundClicks(
        backgroundRedis,
        new ClickWorker({
          redis: backgroundRedis,
          logger,
          events: new PrismaClickEventRepository(db),
          isDatabaseUp: () => db.$queryRaw`SELECT 1`.then(() => true, () => false),
          // Instances may share this name: Redis gives each message to one reader.
          consumer: "background",
          blockMs: 0,
        }),
        runInBackground,
        (err) => logger.warn({ err }, "Storing clicks failed"),
      )
    : undefined;
  const clicks = backgroundClicks
    ?? (redis ? new RedisClickPublisher(redis, onRedisError("publish click")) : noClickPublisher);
  const memoryLimiter = new MemoryRateLimiter();
  const limiter = redis
    ? new RedisRateLimiter(redis, memoryLimiter, onRedisError("rate limit"))
    : memoryLimiter;

  const lookup = new CachedUrlLookup(cache, async (key) => {
    const target = await urls.findRedirectTarget(key);
    return target && { ...target, expiresAt: target.expiresAt?.getTime() ?? null };
  });
  const urlService = new UrlService({
    urls,
    idempotency: new PrismaIdempotencyStore(db),
    domains,
    domainResolver,
    generator: new SecureRandomBase62Generator(),
    invalidate: (key, version) => lookup.invalidate(key, version),
    publicBaseUrl: config.PUBLIC_BASE_URL,
  });
  const authService = new AuthService({
    users: new PrismaUserRepository(db),
    sessions: new PrismaSessionRepository(db),
    jwtSecret: config.JWT_SECRET,
  });
  const analyticsService = new AnalyticsService(
    new PrismaAnalyticsRepository(db),
    urlService,
    config.PUBLIC_BASE_URL,
  );

  let draining = false;
  const http = express();
  http.disable("x-powered-by");
  http.set("trust proxy", config.TRUST_PROXY_HOPS);
  http.use(
    pinoHttp({
      logger,
      genReqId: requestId,
      // Headers are left out because they contain tokens and cookies.
      serializers: {
        req: ({ id, method, url }) => ({ id, method, url }),
        res: ({ statusCode }) => ({ statusCode }),
      },
    }),
  );
  http.use(healthRoutes({ checkDatabase: () => db.$queryRaw`SELECT 1`, isDraining: () => draining }));

  if (config.CRON_SECRET) {
    http.use(
      maintenanceRoutes(config.CRON_SECRET, async () => {
        await backgroundClicks?.drain();
        return cleanUp(db);
      }),
    );
  }

  // Not applied to redirects: Helmet's defaults would hide the referrer from
  // destinations and stop short links from working as image sources.
  http.use(
    "/api",
    helmet(),
    cors({
      origin: config.CORS_ORIGINS,
      credentials: true,
      exposedHeaders: [
        "Idempotency-Replayed", "RateLimit-Limit", "RateLimit-Remaining", "Retry-After", "X-Request-Id",
      ],
      maxAge: 600,
    }),
    (_req, res, next) => {
      // API answers are personal. The website's host may cache proxied responses.
      res.set("Cache-Control", "no-store");
      next();
    },
    identify(config.JWT_SECRET),
    apiRateLimit(limiter, {
      anonymous: config.RATE_LIMIT_ANONYMOUS,
      FREE: config.RATE_LIMIT_FREE,
      PRO: config.RATE_LIMIT_PRO,
    }),
  );
  const json = express.json({ limit: "16kb" });
  http.use(
    "/api/v1/auth",
    json,
    authRoutes(authService, {
      secureCookie: config.NODE_ENV === "production",
      limitByIp: passwordLimitByIp(limiter, config.RATE_LIMIT_AUTH),
      limitByEmail: passwordLimitByEmail(limiter, config.RATE_LIMIT_AUTH),
    }),
  );
  http.use("/api/v1", requireUser, json, analyticsRoutes(analyticsService));
  http.use("/api/v1/urls", urlRoutes(urlService));

  http.use(redirectRoutes(new RedirectService(domainResolver, lookup), clicks));
  http.use(notFoundHandler);
  http.use(errorHandler);

  return {
    http,
    logger,
    drain() {
      draining = true;
    },
    async close() {
      redis?.disconnect();
      backgroundRedis?.disconnect();
      await db.$disconnect();
    },
  };
}
