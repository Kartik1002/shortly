# Architecture Evolution

How Shortly grows, and what evidence justifies each step.

**Current state:** Stage 3 works locally: API, Redis, a click worker and a website. [architecture.md](architecture.md) describes it. An older API without accounts runs on Neon Functions; the new version is not deployed.

| Stage | Architecture | Scope | Status |
|---|---|---|---|
| 1 | Single PostgreSQL | Build | Done |
| 2 | PostgreSQL + Redis | Build | Done locally |
| 3 | Async analytics and workers | Build | Done locally, without the outbox |
| 4 | Hash-based logical partitioning | Local experiment | Simulated in [Scale Lab](scale-lab.md); no database experiment yet |
| 5 | Distributed key-value storage | Design only | Proposal |
| 6 | Multi-region | Design only | Proposal |

This project does not support trillions of links. Stages 5 and 6 explain how it *could* evolve.

## Feature roadmap

| ID | Feature | Main concepts | Status |
|---|---|---|---|
| F0 | Express foundation: config, logging, errors, health, shutdown | Failure handling | Done |
| F1 | Database schema and repositories | Composite keys, indexes | Done |
| F2 | Authentication | JWT, refresh rotation | Done |
| F3 | Short codes and URL creation API | Uniqueness, retries | Done |
| F4 | Idempotent creation | Transactions, isolation | Done |
| F5 | Redirect | Hot path, HTTP caching | Done |
| F6 | Link management | Cursor pagination, optimistic locking | Done |
| F7 | PostgreSQL-only benchmark | Load testing, pooling | Done locally |
| F8 | Redis cache and comparison | Invalidation, stampede | Done |
| F9 | Rate limiting and URL safety | Atomic Lua, abuse | Done for the API; not for redirects |
| F10 | Click pipeline | Streams, at-least-once delivery | Done |
| F11 | Outbox for cache invalidation | Dual-write problem | Planned |
| F12 | Analytics API | Aggregation | Done |
| F13 | Partitioning experiment | Virtual buckets, consistent hashing | Simulator done; PostgreSQL experiment planned |
| F14 | Failure testing | Backpressure, degradation | Planned |
| F15 | Next.js client | API-only frontend | Done |
| F16 | Deployment | Neon, Vercel, connection limits | Configuration ready, not deployed |

The PostgreSQL-only benchmark comes before Redis, so there is a real baseline to compare with.

## API modules

See [url-api.md](url-api.md). Domains and `/docs` are proposed; the rest exists.

| Module | Endpoints |
|---|---|
| Auth | `POST /api/v1/auth/register`, `/login`, `/refresh`, `/logout` |
| URLs | `POST`, `GET /api/v1/urls`; `GET`, `PATCH`, `DELETE /api/v1/urls/:code` |
| Analytics | `GET /api/v1/analytics`, `GET /api/v1/urls/:code/analytics` |
| Domains | `POST`, `GET /api/v1/domains`; `POST /api/v1/domains/:id/verify` |
| Redirect | `GET /:shortCode`, with the domain taken from the `Host` header |
| Operations | `GET /health`, `GET /ready`, `GET /docs` |

## Folder structure

```text
server/src/modules/<feature>/     route, controller, service, validator
client/                           Next.js website
packages/
  database/                       schema, migrations, connection, repositories
  scale-lab/                      simulator, used only by the website
  shared/                         API contracts; created when the client needs them
  config/                         created when two packages share configuration
docs/
```

---

## Stage 1: Single PostgreSQL database

```text
Next.js ----> Express API ----> PostgreSQL
Visitor ----> Express /:code -------^
```

- **Previous limitation:** None. This is the starting point.
- **New problem:** Store links correctly under concurrent writes and redirect quickly.
- **Why this architecture:** One database gives transactions, constraints and simple operations.
- **Components introduced:** Express API, PostgreSQL, Next.js client.
- **Complexity added:** Migrations and connection pooling.
- **Trade-offs accepted:** PostgreSQL is a single point of failure, and every redirect uses a database connection.
- **Built so far:** Schema, migration, repositories and code generation. See [database-design.md](database-design.md).
- **Trigger for next stage:** Redis is a project requirement, so we built Stage 2 either way. In the local baseline, PostgreSQL alone served about 1,100 redirects per second, and more users only added waiting time.

## Stage 2: PostgreSQL + Redis

```text
Visitor --> Express --> Redis -- hit --> 302
                          |
                         miss --> PostgreSQL --> fill Redis --> 302
```

- **Previous limitation:** Repeated reads of the same popular links use database connections.
- **New problem:** Two copies of the data can disagree.
- **Why change:** Redirects are read-heavy, and links rarely change after creation.
- **Components introduced:** Redis for caching, later also for rate limiting.
- **Complexity added:** Invalidation, stampede protection, timeouts and fallback.
- **Trade-offs accepted:** A changed link may redirect to its old destination for a short, bounded time.
- **Built:** see [caching.md](caching.md).
- **Measured locally:** 1.7 to 2.1 times the throughput on normal traffic with 50 or 200 users, and no clear gain for a single hot link. See [benchmark-results.md](benchmark-results.md).
- **Trigger for next stage:** We need click analytics, and writing to PostgreSQL during each redirect would undo the benefit of the cache.

## Stage 3: Asynchronous analytics and background workers

```text
Redirect --> Redis Stream --> Worker --> PostgreSQL (events + daily totals)
Link update --> PostgreSQL (link + outbox row) --> Worker --> clear cache
```

- **Previous limitation:** Counting clicks inside the redirect adds latency. All clicks on a viral link would also compete for one row lock.
- **New problem:** Delivery can be duplicated, delayed or lost.
- **Why change:** The visitor should not wait for analytics.
- **Components introduced:** Redis Stream, worker process (same codebase, separate entry point), outbox table, daily aggregates.
- **Complexity added:** Deduplication, retries, lag monitoring and backpressure.
- **Built:** stream, worker, daily totals. See [analytics.md](analytics.md). The outbox is still planned.
- **On Vercel:** there is no permanent worker. The API runs the worker's code after each redirect (DEC-023).
- **Trade-offs accepted:** Analytics are eventually consistent. If Redis is unavailable, some clicks are lost while redirects continue.
- **Trigger for next stage:** Table and index size cause measurable problems such as slow maintenance or an index that no longer fits in memory.

**Why the outbox is not used for clicks:** An outbox makes an event atomic with a database change. A redirect changes nothing in the database, so an outbox would only add a write to the hottest path.

## Stage 4: Hash-based logical partitioning

```text
bucket = hash(domain_id, short_code) % 1024
bucket --> lookup map --> partition or shard
```

- **Previous limitation:** One very large table and its indexes become hard to maintain.
- **New problem:** Choosing where a row lives, and moving data without remapping everything.
- **Why change:** Fixed virtual buckets separate "which bucket is this key in?" from "which node holds the bucket?".
- **Components introduced:** Hash-partitioned test table, bucket map, consistent-hash simulation.
- **Complexity added:** Partition management and cross-partition queries.
- **Trade-offs accepted:** Listing one user's links becomes harder, because links are distributed by code.
- **Trigger for next stage:** One primary cannot hold the data or accept the writes, even after tuning.

Partitioning inside one PostgreSQL server does not add hardware capacity. A single-row primary-key lookup may not get faster either. F13 will measure this.

## Stage 5: Distributed key-value storage (design only)

- **Previous limitation:** One primary's storage and write capacity.
- **New problem:** Rebalancing, replication and secondary access patterns.
- **Why change:** A redirect is a lookup by key, which suits a key-value store.
- **Components proposed:** Replicated key-value store for `code -> destination`; PostgreSQL for users; separate storage for listing links by owner; analytical store for clicks.
- **Complexity added:** No simple cross-store transactions; backfills and dual-write risks.
- **Trade-offs accepted:** Less flexible queries and more eventual consistency.
- **Trigger for next stage:** Visitors far from the region see unacceptable latency, or a regional outage is no longer tolerable.

### Rough sizing (estimates, not measurements)

Assumes 500 bytes per link including overhead, and 3 replicas.

| Links | One copy | Three copies |
|---|---|---|
| 1 billion | 0.5 TB | 1.5 TB |
| 1 trillion | 500 TB | 1.5 PB |

One trillion links on one domain would fill 28% of the 7-character code space, so new codes would need 8 characters long before that.

## Stage 6: Multi-region architecture (design only)

- **Previous limitation:** Distance adds latency, and one region is one failure domain.
- **New problem:** Two regions could accept the same custom alias at the same time.
- **Why change:** Local reads and survival of a regional outage.
- **Components proposed:** Global routing, regional caches and replicas, and a home region per code or a globally consistent write path.
- **Complexity added:** Replication lag, conflict handling and failover drills.
- **Trade-offs accepted:** Reads stay local and fast. Creating an alias may be slower because it needs one authority.
- **Trigger for further change:** Defined by real latency, availability and cost targets.

---

## Stage completion template

Added to a stage when it is built:

```markdown
**Completed on:**
**What was built:** (file paths)
**Evidence for the change:** (benchmark or problem IDs)
**What differed from the plan:**
```
