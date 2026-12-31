# Redis Caching for Redirects

Code: [server/src/modules/url-cache](../server/src/modules/url-cache). Tests: [url-cache.test.ts](../server/test/url-cache.test.ts).

| Part | Responsibility |
|---|---|
| `UrlCache` | Interface: get, set, invalidate. Never throws |
| `RedisUrlCache` | Stores entries in Redis |
| `CachedUrlLookup` | Cache-aside logic and request coalescing |

The module does not import Express, controllers or repositories. It receives a function that loads from the database.

## How it works

```text
find(key) -> Redis hit  -> return
          -> Redis miss -> is this link already being loaded here?
                             yes -> wait for the same result
                             no  -> read PostgreSQL -> return -> store in Redis in the background
```

**Key:** `url:{domainId}:{shortCode}`
**Value:** `<version>|<JSON>`, `0|missing`, or `<version>|stale`

| Setting | Default |
|---|---|
| `CACHE_TTL_SECONDS` | 300 |
| `CACHE_NEGATIVE_TTL_SECONDS` | 30 |
| `REDIS_TIMEOUT_MS` | 100 |
| `REDIS_URL` | Not set: redirects use PostgreSQL only |
| `URL_CACHE_ENABLED` | `true`. `false` turns off only this cache |

Each TTL is shortened by a random 0 to 10%, so links cached together do not all expire together.

## Why invalidation does not simply delete the key

```text
1. Request A reads version 1 from PostgreSQL and is slow
2. The owner changes the link to version 2
3. The cache key is deleted
4. Request A stores version 1       <- old URL is back for the whole TTL
```

After a delete, Redis has nothing to compare version 1 with. So invalidation writes a small marker, `2|stale`, for 30 seconds. Readers treat it as a miss, and a Lua script refuses any write older than version 2. Redis runs the script as one step, so nothing can happen between the check and the write.

Creating a link does the same with version 1. This stops a late "missing" result (version 0) from hiding a new link.

## When Redis fails

| Failure | Behavior |
|---|---|
| Not configured | PostgreSQL only |
| Down | Commands fail at once, PostgreSQL answers, reconnection continues in the background |
| Connected but not answering | One timeout (100 ms), then PostgreSQL |
| Corrupt entry | Treated as a miss |

`/ready` does not check Redis, because the service works without it.

## Consistency: what is guaranteed

PostgreSQL is the source of truth. The cache is **eventually consistent**.

| Situation | How old can a redirect be? |
|---|---|
| Normal update, disable or delete | New requests see the change once the API has responded |
| Redirects already running during the update | May still use the old version |
| Request that joined a read already running on **another** server | May get the old version, for as long as that one read takes |
| Redis unreachable during the update | Up to the TTL (5 minutes), if the old entry survives |
| Database read slower than 30 seconds | Can store an old version after the marker expires; limited by the TTL |
| Row changed by hand in PostgreSQL | Up to the TTL |
| Custom domain removed or changed | Up to 60 seconds |
| Expiry time reached | Not affected: the time is checked on every request |

## Known limitations

- **Lost invalidations.** If Redis is unreachable, or the process crashes between the database commit and the invalidation, nothing retries. The TTL is the only protection until the outbox (F11).
- **Coalescing works per process.** Ten servers can send ten reads for the same link, not one.
- **A slow Redis adds up to 100 ms to every redirect.** There is no circuit breaker yet.
- **When Redis fails, all traffic reaches PostgreSQL.** The connection pool limits it, but nothing sheds load yet.
- **Random codes fill the cache.** Someone requesting many unknown codes creates many short-lived entries. API calls have rate limits, but public redirects do not. That limit belongs in front of the application, for example in a CDN.
- **Redis memory:** configure a maximum and an eviction policy in production. Losing entries is safe.

## Is Redis worth it here?

On a laptop, with everything running locally:

- **Normal traffic, 50 or 200 users:** 1.7 to 2.1 times the throughput, and over 99% fewer database queries.
- **Normal traffic, 10 users:** inconclusive. The three runs disagreed.
- **One very popular link:** no clear throughput gain. Requests that arrive together already share one database read.
- **Visits spread over 100,000 links** (older test): 1.6 times the throughput, because only 45% of requests hit the cache.

These numbers do not predict results on Neon. Details: [benchmark-results.md](benchmark-results.md).
