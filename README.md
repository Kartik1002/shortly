# Shortly

A full-stack URL shortener with a cached redirect path, asynchronous click analytics and a carefully constrained PostgreSQL schema.

**[Live demo](https://shortly-lovat-rho.vercel.app/)** · [Architecture](#system-architecture) · [Database design](#database-design) · [API](#api-reference) · [Benchmarks](#benchmarks) · [Run it locally](#local-development)

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/landing-dark.png"><img alt="Shortly landing page" src="docs/images/landing.png"></picture>

## Contents

- [Overview](#overview)
- [Screenshots](#screenshots)
- [Features](#features)
- [System architecture](#system-architecture)
- [Database design](#database-design)
- [Access patterns and scalability](#access-patterns-and-scalability)
- [Benchmarks](#benchmarks)
- [API reference](#api-reference)
- [Local development](#local-development)
- [Testing](#testing)
- [Deployment](#deployment)
- [Engineering decisions](#engineering-decisions)
- [Limitations and future improvements](#limitations-and-future-improvements)
- [Project structure](#project-structure)
- [Further documentation](#further-documentation)

## Overview

Shortly turns long addresses into short links that the owner can edit, pause, expire or delete, and shows how often each link is used.

Shortening a URL is simple. Doing it correctly under concurrency, retries and partial failures is not, and that is what this project is about:

| Problem | How Shortly handles it |
|---|---|
| Two requests want the same short code | The primary key decides; there is no check-then-insert |
| A client retries after a lost response | `Idempotency-Key` returns the first link again |
| Two people edit the same link | Optimistic locking rejects the outdated edit |
| A slow read puts an old URL back in the cache | Versioned cache entries refuse older writes |
| A click event is delivered twice | The event ID makes the second delivery count as zero |
| Redis is down | Redirects fall back to PostgreSQL |

**Technical objectives:** keep the redirect path short, let the database enforce its own rules, keep working without Redis, and measure performance instead of assuming it.

### Technology

| Layer | Technology |
|---|---|
| Website | Next.js 16 (App Router), React 19, TypeScript |
| API | Node.js 22, Express 5, Zod, Pino, Helmet |
| Database | PostgreSQL on Neon, Prisma 7, raw SQL where Prisma is not enough |
| Cache, rate limits, event stream | Redis (ioredis, Lua scripts, Redis Streams) |
| Authentication | JWT access tokens, rotating refresh tokens, scrypt |
| Testing | Jest, Supertest, Playwright, k6 |
| Hosting | Vercel (website and API in one project) |

## Screenshots

The website has a light and a dark theme. It follows the device by default, and the menu at the top right can fix either one.

| Light | Dark |
|---|---|
| ![Links page in the light theme](docs/images/dashboard.png) | ![Links page in the dark theme](docs/images/dashboard-dark.png) |

The images below follow your own device theme.

| Your links | Creating a link |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png"><img alt="List of links with copy, details, pause and delete actions" src="docs/images/dashboard.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/create-link-dark.png"><img alt="Form with custom ending, expiry date and redirect type" src="docs/images/create-link.png"></picture> |
| Copy, edit, pause or delete links. Paused links are marked. | Optional custom ending, expiry date and redirect type. |

| Analytics for all links | Details of one link |
|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/analytics-dark.png"><img alt="Clicks per day, devices, referrers and most visited links" src="docs/images/analytics.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/link-details-dark.png"><img alt="Edit form and analytics of a single link" src="docs/images/link-details.png"></picture> |
| Daily clicks, devices, referring sites and the most visited links. | Change the destination or expiry, with analytics for this link. |

| Registration | Login | Scale Lab |
|---|---|---|
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/register-dark.png"><img alt="Registration page" src="docs/images/register.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/login-dark.png"><img alt="Login page" src="docs/images/login.png"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/images/scale-lab-dark.png"><img alt="Scale Lab sharding simulator" src="docs/images/scale-lab.png"></picture> |
| Passwords need at least 12 characters. | Wrong email and wrong password give the same message. | Simulates sharding in the browser. Not connected to real data. |

## Features

Everything in this section is implemented. Planned work is listed under [Limitations](#limitations-and-future-improvements).

### Core features

- **Short links** with random 7-character Base62 codes or custom aliases of 3 to 32 characters
- **Redirects** with `302` (default) or `307`, so edits reach every visitor
- **Link management:** list, edit, pause, resume and delete. A deleted code is never reused.
- **Expiry dates**, checked on every redirect
- **Accounts:** registration, login, logout, and logout from all devices (API only)
- **Analytics:** clicks by day, week or month, device types, referring sites and the ten most visited links
- **Light and dark themes** that follow the device, with a manual choice saved in the browser

### Backend engineering

| Area | Implementation |
|---|---|
| Data integrity | Composite keys, foreign keys and `CHECK` constraints; optimistic locking with a `version` column |
| Caching | Cache-aside with random TTL variation, caching of missing codes, and shared database reads for simultaneous misses |
| Cache invalidation | Versioned markers, compared and written atomically in Lua |
| Analytics pipeline | Redis Streams with batches, retries with growing delays and a dead-letter stream |
| Rate limiting | Token bucket in Redis per user or IP address; in-memory fallback without Redis |
| Idempotency | Key and link are saved in one transaction; keys last 24 hours |
| Pagination | Keyset cursor, so later pages do not get slower as with `OFFSET` |
| Validation | Zod schemas; blocks non-HTTP schemes, embedded credentials and redirect loops |
| Error handling | One JSON format with a request ID; no internal details in responses |
| Operations | Structured logs, `/health` and `/ready`, graceful shutdown, scheduled clean-up |

**Scale Lab** is a separate educational simulator for hash sharding, consistent hashing, hot links and node failures. It runs in the browser and the server does not use it. See [docs/scale-lab.md](docs/scale-lab.md).

## System architecture

```mermaid
flowchart LR
  O[Link owner's browser] -- "pages" --> W[Next.js website]
  O -- "/api/v1/*" --> A[Express API]
  V[Visitor] -- "GET /abc" --> A
  A -- "cache, rate limits" --> R[(Redis)]
  A -- "links, accounts, reports" --> P[(PostgreSQL)]
  A -- "click events" --> S[[Redis Stream]]
  S --> K[Click processor]
  K -- "events and daily totals" --> P
  K -. "after 5 failures" .-> D[[Dead-letter stream]]
```

| Component | Responsibility | If it fails |
|---|---|---|
| **Next.js website** | User interface only. Talks to the API and never to the database. | Redirects and the API keep working |
| **Express API** | All business logic: accounts, links, redirects, reports | The service is down |
| **PostgreSQL** | Source of truth for all permanent data | Cached links still redirect for up to 5 minutes; other requests get `503` |
| **Redis** | Link cache, shared rate limits, click stream | Redirects read PostgreSQL, limits apply per process, new clicks are lost |
| **Click processor** | Moves clicks from the stream to PostgreSQL | Clicks wait in the stream |

**The click processor runs in one of two ways**, with the same code:

- **On a permanent server:** a separate worker process, [worker.ts](server/src/worker.ts). `npm run demo` uses this.
- **On Vercel,** which has no permanent processes: the API drains the stream with `waitUntil` after it has sent the redirect. A daily cron job handles leftovers and clean-up.

Inside the API, routes translate HTTP, services hold the rules and repositories hold the SQL. [app.ts](server/src/app.ts) is the only file that connects them.

### Creating a link

1. The token is verified, the rate limit is checked and the body is validated.
2. Without an alias, the API generates a random code.
3. `INSERT ... ON CONFLICT DO NOTHING` tries to claim the code. If a random code is taken, the API tries another, up to 5 times. A taken alias returns `409`.
4. With an `Idempotency-Key`, the key and the link are committed in one transaction.
5. The cache entry is invalidated, because an earlier visit may have cached the code as missing.

### Redirecting a visitor

```mermaid
sequenceDiagram
  actor V as Visitor
  participant A as Express API
  participant R as Redis
  participant P as PostgreSQL
  V->>A: GET /abc
  A->>R: Look up the link
  alt Cache miss or Redis unavailable
    A->>P: Read one row by primary key
    A-)R: Store the link
  end
  Note over A: Check status and expiry
  A-->>V: 302 with Location
  A-)R: Add click to the stream
  Note over R,P: Later, in batches
  R-)P: Store events and daily totals
```

The visitor never waits for analytics.

### Authentication

- Login returns a **15-minute JWT**, which the website keeps in memory and not in `localStorage`.
- It also sets a **30-day refresh token** in an `HttpOnly`, `SameSite=Strict` cookie. PostgreSQL stores only its SHA-256 hash.
- Each refresh replaces the token. If an old token is used again after a 10-second grace period, the whole session ends, because someone may hold a copy.

## Database design

```mermaid
erDiagram
  USERS ||--o{ URL_MAPPINGS : owns
  USERS |o--o{ CUSTOM_DOMAINS : owns
  USERS ||--o{ SESSIONS : "logs in with"
  USERS ||--o{ IDEMPOTENCY_KEYS : sends
  CUSTOM_DOMAINS ||--o{ URL_MAPPINGS : serves
  URL_MAPPINGS ||--o{ URL_ANALYTICS : "daily totals"
  URL_MAPPINGS ||--o{ CLICK_BREAKDOWNS : "daily totals by type"
  URL_MAPPINGS ||..o{ CLICK_EVENTS : "no foreign key"

  USERS {
    uuid id PK
    varchar email UK
    text password_hash
    user_plan plan "FREE or PRO"
    timestamptz created_at
    timestamptz updated_at
  }
  CUSTOM_DOMAINS {
    uuid id PK
    uuid owner_id FK "null for the platform domain"
    varchar hostname UK
    timestamptz verified_at
    timestamptz created_at
    timestamptz updated_at
  }
  URL_MAPPINGS {
    uuid domain_id PK, FK
    varchar short_code PK
    text destination_url
    uuid owner_id FK
    url_status status
    smallint redirect_status
    int version
    timestamptz expires_at
    timestamptz created_at
    timestamptz updated_at
  }
  CLICK_EVENTS {
    uuid id PK
    uuid domain_id
    varchar short_code
    timestamptz occurred_at
    char country_code "never filled yet"
    varchar referrer "hostname only"
    varchar device_type
  }
  URL_ANALYTICS {
    uuid domain_id PK, FK
    varchar short_code PK, FK
    date date PK
    bigint click_count
    timestamptz updated_at
  }
  CLICK_BREAKDOWNS {
    uuid domain_id PK, FK
    varchar short_code PK, FK
    date date PK
    varchar dimension PK "device or referrer"
    varchar value PK
    bigint click_count
  }
  SESSIONS {
    uuid id PK
    uuid user_id FK
    bytea token_hash
    timestamptz created_at
    timestamptz rotated_at
    timestamptz expires_at
    timestamptz revoked_at
  }
  IDEMPOTENCY_KEYS {
    uuid owner_id PK, FK
    varchar key PK
    bytea request_hash
    smallint response_status
    jsonb response_body
    timestamptz created_at
    timestamptz expires_at
  }
  ID_RANGE_COUNTERS {
    varchar name PK
    bigint next_id
  }
```

Sources: [schema.prisma](packages/database/prisma/schema.prisma) and the [SQL migrations](packages/database/prisma/migrations).

| Table | Purpose |
|---|---|
| `users` | Accounts. The plan decides the rate limit. |
| `custom_domains` | Hostnames that serve links. Includes one row for Shortly's own domain. |
| `url_mappings` | Short code to destination, with status, expiry and version |
| `click_events` | Raw clicks, append-only |
| `url_analytics`, `click_breakdowns` | Daily totals that the reports read |
| `sessions` | One row per login, with the hash of the current refresh token |
| `idempotency_keys` | The saved response to a create request |
| `id_range_counters` | Supports a prototype code generator that the application does not use |

### Indexes

Besides the primary keys and the unique constraints on `users.email` and `custom_domains.hostname`:

| Index | Why it exists |
|---|---|
| `url_mappings (owner_id, created_at DESC)` | Lists an owner's links, newest first |
| `url_mappings (expires_at)` for active links with an expiry date | Finds overdue links. Partial, so finished links leave the index. |
| `custom_domains (owner_id)` | Domains by owner and the foreign-key check |
| `sessions (user_id)` | Logs out all devices |
| `sessions (expires_at)`, `idempotency_keys (expires_at)` | Deletes old rows |

### Key design decisions

- **Uniqueness belongs to the database.** The primary key `(domain_id, short_code)` guarantees one link per code and domain, even with concurrent inserts. The same index serves the redirect lookup.
- **Codes are compared byte by byte** (`COLLATE "C"`), so `abc` and `ABC` are different codes on every server.
- **Every link has an owner** through a required foreign key. Updates check the owner inside the `UPDATE` statement.
- **Deletion changes the status only.** The row remains, so nobody can take over an old code.
- **Analytics are stored twice:** raw events make duplicates detectable, and daily totals keep reports small. One SQL statement writes both.
- **`click_events` has no foreign key and no secondary index**, because it is the most write-heavy table and reports never read it.
- **Rules live in constraints too:** code format, URL length, redirect status, lowercase emails and non-negative counters.

The schema supports custom domains, but there is no API for adding or verifying them yet. More detail, including rejected indexes: [docs/database-design.md](docs/database-design.md).

## Access patterns and scalability

| Operation | Query | Index or constraint |
|---|---|---|
| Create a link | `INSERT ... ON CONFLICT DO NOTHING RETURNING` | Primary key |
| Resolve a code | Redis, then five columns by `(domain_id, short_code)` | Primary key |
| List a user's links | Keyset condition on `(created_at, domain_id, short_code)` with `LIMIT` | `(owner_id, created_at DESC)` |
| Update or delete | `UPDATE ... WHERE` key, owner and version match | Primary key |
| Analytics for one link | Daily totals joined to the link, filtered by date | Primary keys |
| Analytics for all links | Daily totals of all the owner's links | Owner index, then the totals' primary keys |

With 500,000 links on a laptop, the first page of a user's links took 0.05 ms with the index and 53 ms without it, and read 25 instead of 8,727 buffers. Each time is a single measurement ([query plans](docs/evidence/2026-12-31-query-plans.txt)).

### What exists today

- **Read-heavy traffic:** cache-aside with a 5-minute TTL. Unknown codes are cached for 30 seconds.
- **Hot links:** simultaneous misses for one link share a single database read per process.
- **Connection pooling:** 10 connections per process (5 per instance on Vercel), through Neon's pooler.
- **Stateless API:** instances share nothing except PostgreSQL and Redis, so more can run side by side.

### What is proposed, not built

1. **Partition `click_events` by time**, so old events can be dropped cheaply.
2. **Add read replicas** for reports. Redirects could follow if slightly old data is acceptable.
3. **Shard `url_mappings` by a hash of the key**, through fixed virtual buckets. A redirect then needs one shard. Listing a user's links would need a second table organized by owner.

Scale Lab simulates the third step, but no database has been sharded. Shortly has not been tested at very large scale. The reasoning is in [docs/architecture-evolution.md](docs/architecture-evolution.md).

## Benchmarks

k6, the API, PostgreSQL and Redis shared one laptop (Intel i5-1135G7, 8 GB RAM). The values are medians of three runs and **do not show production capacity**.

| Scenario | Users | Requests/s without → with cache | p95 without → with cache |
|---|---|---|---|
| Redirects | 50 | 1,551 → 3,160 | 49.9 → 20.6 ms |
| Redirects | 200 | 1,595 → 2,851 | 163.7 → 99.0 ms |
| 95% redirects, 5% API | 50 | 1,623 → 2,424 | 45.5 → 33.1 ms |
| One hot link | 50 | 3,158 → 2,973 | 23.4 → 22.7 ms |

- In the redirect tests above, the cache removed **over 99% of database queries**.
- It did **not** help a single hot link, because shared reads already protect the database there.
- With only 10 users, the runs disagreed, so that result is inconclusive.

Method, all results and raw data: [docs/benchmark-results.md](docs/benchmark-results.md).

## API reference

Base path: `/api/v1`. Protected endpoints need `Authorization: Bearer <accessToken>`.

### Authentication

| Method | Path | Purpose | Auth | Success | Errors |
|---|---|---|---|---|---|
| `POST` | `/auth/register` | Create an account and log in | – | `201` | `400`, `409` |
| `POST` | `/auth/login` | Log in | – | `200` | `400`, `401` |
| `POST` | `/auth/refresh` | Get a new access token | Cookie | `200` | `401`, `409` |
| `POST` | `/auth/logout` | End this session | Cookie | `204` | |
| `POST` | `/auth/logout-all` | End all sessions | Token | `204` | `401` |
| `GET` | `/auth/me` | Current user | Token | `200` | `401` |

Register and login take `{ "email": "...", "password": "..." }`. Register, login and refresh set the refresh cookie and return:

```json
{
  "accessToken": "<jwt>",
  "expiresIn": 900,
  "user": { "id": "01a2d246-f256-754e-a1e5-f282e10beca2", "email": "you@example.com", "plan": "FREE" }
}
```

### Links

All need a token, so all can return `401`.

| Method | Path | Purpose | Success | Errors |
|---|---|---|---|---|
| `POST` | `/urls` | Create a link | `201` | `400`, `409`, `422`, `503` |
| `GET` | `/urls?limit=20&cursor=` | List links, at most 100 per page | `200` | `400` |
| `GET` | `/urls/:code` | Read one link | `200` | `403`, `404`, `410` |
| `PATCH` | `/urls/:code` | Change, pause or resume | `200` | `400`, `403`, `404`, `409`, `410` |
| `DELETE` | `/urls/:code` | Delete; safe to repeat | `204` | `403`, `404` |

| Body field | `POST` | `PATCH` | Rules |
|---|---|---|---|
| `destinationUrl` | Required | Optional | `http` or `https`, at most 2,048 characters |
| `alias` | Optional | – | 3 to 32 letters, digits, `-` or `_` |
| `domain` | Optional | – | A verified custom domain |
| `redirectStatus` | Optional | Optional | `302` or `307` |
| `expiresAt` | Optional | Optional | Future ISO 8601 time; `null` removes it |
| `status` | – | Optional | `ACTIVE` or `DISABLED` |
| `version` | – | Optional | The version you last read; returns `409` if it is outdated |

```bash
curl -X POST http://localhost:3000/api/v1/urls \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 7c9e6679-7425-40de-944b-e07fc1f90ae7" \
  -d '{"destinationUrl":"https://example.com/spring","alias":"spring-sale"}'
```

```json
{
  "code": "spring-sale",
  "shortUrl": "http://localhost:3000/spring-sale",
  "destinationUrl": "https://example.com/spring",
  "status": "ACTIVE",
  "redirectStatus": 302,
  "version": 1,
  "expiresAt": null,
  "createdAt": "2027-01-01T17:23:15.219Z",
  "updatedAt": "2027-01-01T17:23:15.219Z"
}
```

The list returns `{ "items": [...], "nextCursor": null }`.

### Redirects

| Method | Path | Result |
|---|---|---|
| `GET` | `/:code` | `302` or `307` with `Location` |
| | | `404` if the link is unknown or paused |
| | | `410` if it is expired or deleted |

### Analytics

| Method | Path | Purpose | Auth | Errors |
|---|---|---|---|---|
| `GET` | `/analytics` | All links, plus `topUrls` | Token | `400`, `401` |
| `GET` | `/urls/:code/analytics` | One link | Token | `400`, `401`, `403`, `404` |

Both accept `from` and `to` (UTC dates, at most 366 days) and `interval` (`day`, `week` or `month`). The default is the last 30 days.

```json
{
  "code": "spring-sale",
  "from": "2027-01-01", "to": "2027-01-01", "interval": "day",
  "totalClicks": 1,
  "series": [{ "start": "2027-01-01", "clicks": 1 }],
  "devices": [{ "value": "bot", "clicks": 1 }],
  "referrers": [{ "value": "direct", "clicks": 1 }]
}
```

### Errors and rate limits

```json
{
  "error": {
    "code": "ALIAS_TAKEN",
    "message": "This alias is already in use",
    "requestId": "d8828fe1-dc9d-49b2-be9d-0906bf79ab07"
  }
}
```

Validation errors also contain `details`. Any API request can return `429` with `Retry-After`, or `503` if PostgreSQL is unavailable.

| Caller | Default limit |
|---|---|
| No valid token | 60 requests per minute and IP address |
| Free plan | 120 per minute |
| Pro plan | 1,200 per minute. There is no way to buy it; it is set in the database. |
| Register and login | 10 per minute and IP address; login also 10 per 15 minutes and account |

`GET /health` shows that the process runs. `GET /ready` also checks PostgreSQL. More rules: [docs/url-api.md](docs/url-api.md).

## Local development

**You need** Node.js 22.12 or newer and Git.

```bash
git clone https://github.com/Kartik1002/shortly.git
cd shortly
npm install
```

### Quick start

```bash
npm run demo
```

This builds everything and starts the website, the API and the worker with temporary PostgreSQL and Redis-compatible servers. You do not need Docker or a database. Open http://localhost:3001 and register. All data is gone when you stop it with Ctrl+C.

### With your own databases

1. Create an empty PostgreSQL database, locally or on [Neon](https://neon.com), and start a Redis server.
2. Copy the example file:

   ```bash
   cp .env.example .env.local
   ```

3. Fill in these values. [.env.example](.env.example) explains the others.

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Connection for the application (pooled on Neon) |
   | `DATABASE_URL_UNPOOLED` | Direct connection for migrations. Without a pooler, use the same value. |
   | `JWT_SECRET` | At least 32 random characters |
   | `REDIS_URL` | For example `redis://localhost:6379`. Without it there is no cache and no click analytics. |

4. Prepare the database:

   ```bash
   npm run db:generate   # create the Prisma client
   npm run db:migrate    # apply the migrations
   npm run db:seed       # optional sample data
   ```

5. Start each part in its own terminal:

   ```bash
   npm run dev           # API:     http://localhost:3000
   npm run dev:worker    # worker:  needs REDIS_URL
   npm run dev:client    # website: http://localhost:3001
   ```

## Testing

| Command | What it does |
|---|---|
| `npm test` | 199 unit and integration tests on temporary PostgreSQL and Redis servers |
| `npm run test:e2e` | 8 browser tests. Needs Chrome and a running `npm run demo`. |
| `npm run typecheck` | TypeScript checks. Run `npm run db:generate` first. |
| `npm run bench -- <path to k6>` | Load tests with and without the cache. Run `npm run build:server` first. |
| `npm run db:explain` | Query plans with and without indexes |

The integration tests use real databases. They cover concurrent code collisions, refresh-token reuse, outdated cache writes, duplicate click events and Redis failures.

## Deployment

The website and the API run as two services in **one Vercel project** on one domain: https://shortly-lovat-rho.vercel.app. On 1 January 2027, registration, login, link creation, redirects and click analytics were checked there: 60 test visits produced 60 recorded clicks.

| Part | Host |
|---|---|
| Website and API | Vercel, Singapore region, using [Vercel Services](https://vercel.com/docs/services) (beta) |
| PostgreSQL | Neon, Singapore |
| Redis | Any provider with a `redis://` or `rediss://` address |
| Daily clean-up | Vercel Cron, 20:00 UTC |

[vercel.json](vercel.json) sends `/api/*` and possible short codes to Express, and everything else to Next.js.

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes | Pooled Neon connection |
| `DATABASE_URL_UNPOOLED` | Yes | Direct connection for migrations |
| `JWT_SECRET` | Yes | Signs access tokens |
| `CRON_SECRET` | Yes | Protects the clean-up endpoint |
| `REDIS_URL` | For cache and analytics | Redis connection |

1. Import the repository in Vercel. Keep the root directory at the top folder and choose the **Services** framework.
2. Add the variables for **Production** and allow access to Vercel's system environment variables.
3. Deploy. Production builds run pending migrations first, and a failed migration stops the release. Preview builds never migrate.
4. Check that `/ready` returns `{"status":"ok"}`.

The full guide, operations table and an untested Render alternative are in [docs/deployment.md](docs/deployment.md).

## Engineering decisions

All of these are implemented.

| Problem | Choice | Alternatives | Trade-off |
|---|---|---|---|
| **Where to store links** | PostgreSQL | Distributed key-value store | Constraints, joins and transactions in one place, but sharding would be our own work |
| **Identity of a link** | `(domain_id, short_code)` | `short_code` alone | Each domain has its own codes, but the key is wider and repeated in the analytics tables |
| **Generating codes** | 7 secure random Base62 characters, retry on conflict | Encoded sequence, truncated hash, Snowflake ID | Hard to guess and needs no coordination, but collisions grow as the 3.5 trillion codes fill up |
| **Redirect status** | `302` with `no-store` | `301` | Edits and clicks are never missed, but every visit reaches the server |
| **Cache invalidation** | Versioned marker for 30 seconds | Delete the key | A slow read cannot restore an old URL, but each write needs a Lua script |
| **Counting clicks** | Redis Stream, batched into PostgreSQL | `UPDATE clicks + 1` during the redirect | Fast redirects without row-lock queues, but reports lag and a Redis failure can lose clicks |
| **Transactions** | Single statements; an explicit transaction only for idempotent creation | A transaction around every operation | Short locks, but the rules must fit into one statement |
| **Sessions** | Short JWT plus rotating refresh token | JWT only, or sessions only | No database read per request, but an access token stays valid for up to 15 minutes after logout |
| **Background work on Vercel** | After the response, in the same function | Permanent worker on another host | One platform, but with little traffic a failed click may wait up to a day |

## Limitations and future improvements

Nothing in the last column is built.

| Limitation | Why it matters | Possible improvement |
|---|---|---|
| **One primary database, no sharding** | Writes and storage are limited to one server | Partition events first, then shard links by key |
| **Cache invalidation is not retried** | If Redis is unreachable during an edit, an old URL can survive for up to 5 minutes | Transactional outbox |
| **Clicks can be lost before Redis accepts them** | Numbers can be slightly low and do not suit billing | Durable log with confirmed writes, at the cost of latency |
| **Raw clicks are kept forever** | The table only grows | Time partitions with a retention period |
| **The overview adds up all links of an owner** | It gets slower for owners with very many links | Daily totals per owner |
| **Redirects have no rate limit** | Scanning for codes puts load on the service | Limits in a CDN or firewall |
| **Without Redis, rate limits apply per process** | Several instances together allow more than the limit | Highly available Redis |
| **One region** | Distant visitors wait longer, and a regional outage stops the service | Edge caching, then read replicas in other regions |
| **No metrics, tracing or alerts** | Problems are found in logs or by users | OpenTelemetry and alerts on errors, latency and stream length |
| **No email verification or password reset** | Anyone can register someone else's address, and a forgotten password cannot be recovered | Email service with single-use tokens |
| **Destinations are not checked for malware** | Short links can hide harmful pages | Safe-browsing check and abuse reports |
| **Custom domains have no management API** | The schema supports them, but users cannot add one | Domain verification through DNS |
| **No CI pipeline** | Tests run only by hand | GitHub Actions for types, tests and builds |
| **Load tests ran on one laptop** | Production capacity is unknown | Test a separate environment from another machine |

## Project structure

```text
client/                 Next.js website
  app/                  Pages: links, analytics, login, register, Scale Lab
  components/           Forms, charts, navigation
  lib/api.ts            The only file that calls the API
server/                 Express API and worker
  src/app.ts            Connects all modules
  src/main.ts           Starts a normal server
  src/vercel.ts         Entry point on Vercel
  src/worker.ts         Permanent click worker
  src/modules/          auth, urls, redirect, url-cache, clicks, analytics, ...
  src/middleware/       Authentication, rate limits, errors, request IDs
  test/                 Unit and API tests
packages/database/      Prisma schema, migrations, repositories, tests
packages/scale-lab/     Sharding simulator
load-tests/             k6 scenarios
test/                   Browser tests and the local demo
docs/                   Design documents, benchmark evidence, screenshots
vercel.json             Services, routing and cron job
```

## Further documentation

| Document | Content |
|---|---|
| [Architecture](docs/architecture.md) | Components, login, shutdown |
| [Database design](docs/database-design.md) | Keys, indexes and their cost |
| [Short codes](docs/short-code-generation.md) | Collisions and the prototype generator |
| [API rules](docs/url-api.md) | Validation, status codes, redirect path |
| [Caching](docs/caching.md) | Consistency guarantees and failures |
| [Analytics](docs/analytics.md) | Event pipeline and delivery guarantees |
| [Benchmarks](docs/benchmark-results.md) | Method, results and limits |
| [Deployment](docs/deployment.md) | Setup and operations |
| [Scale Lab](docs/scale-lab.md) | What the simulator does and leaves out |
| [Architecture evolution](docs/architecture-evolution.md) | Completed and proposed stages |
