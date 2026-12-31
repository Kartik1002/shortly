# Database Design

PostgreSQL schema for Shortly, managed by Prisma.

- Schema: [schema.prisma](../packages/database/prisma/schema.prisma)
- Migrations: [first version](../packages/database/prisma/migrations/20261231000000_init/migration.sql), [accounts and analytics](../packages/database/prisma/migrations/20261231120000_auth_and_analytics/migration.sql)
- Raw evidence for every plan and cost below: [2026-12-31-query-plans.txt](evidence/2026-12-31-query-plans.txt)

## Entities and relationships

```text
User 1──* CustomDomain 1──* UrlMapping 1──* UrlAnalytics (one row per UTC day)
 │                              *   ┆
 ├──────────────────────────────┘   └┄┄* ClickEvent (logical link, no foreign key)
 ├──* IdempotencyKey
 └──* Session                    UrlMapping 1──* ClickBreakdown
```

| Entity | Purpose | Primary key |
|---|---|---|
| User | Account that owns links and domains | `id` |
| CustomDomain | A hostname that serves short links | `id` |
| UrlMapping | Short code to destination | `(domain_id, short_code)` |
| ClickEvent | One raw click, append-only | `id`, created by the producer |
| UrlAnalytics | Clicks per link per day | `(domain_id, short_code, date)` |
| ClickBreakdown | Clicks per link, day and device type or referrer | `(domain_id, short_code, date, dimension, value)` |
| Session | One login on one device | `id` |
| IdempotencyKey | Remembers the response to a create request | `(owner_id, key)` |

Another table, `id_range_counters`, supports the leased-range generator. See [short-code-generation.md](short-code-generation.md).

**The platform domain.** A primary key column cannot be null, so links on Shortly's own hostname also need a domain row. The migration inserts one with a fixed ID and no owner. Its hostname, `shortly.localhost`, is only a label: the server recognizes its own hostnames through `PLATFORM_HOSTNAMES`.

**Not enforced by the database:** that a link's owner also owns its custom domain. The URL service checks this.

## Why the key is `(domain_id, short_code)`

- `go.acme.com/sale` and `go.other.com/sale` can both exist.
- One index serves the redirect lookup and guarantees uniqueness, even with concurrent inserts.
- `domain_id` comes first, so the same index also supports the foreign key to `custom_domains`.

The cost is a wider key (16-byte UUID plus the code), repeated in `url_analytics` and `click_events`.

## Access patterns and indexes

| Access pattern | Index used |
|---|---|
| Mapping by domain and code | Primary key of `url_mappings` |
| Links by owner, newest first | `(owner_id, created_at DESC)` |
| Analytics by link and date | Primary key of `url_analytics` |
| Overdue links | `(expires_at) WHERE status = 'ACTIVE' AND expires_at IS NOT NULL` |
| Custom domains by owner | `(owner_id)` on `custom_domains` |
| Sessions of one user (log out everywhere) | `(user_id)` on `sessions` |
| Hourly clean-up of old sessions and idempotency keys | `(expires_at)` on both tables |
| Login by email; domain by hostname | Unique indexes on those columns |

### Why each secondary index exists

**`(owner_id, created_at DESC)`** jumps to one owner and reads their links already ordered by date. It also helps the foreign-key check when a user is deleted. The full sort order ends with `domain_id, short_code` as tie-breakers, but these are not in the index. PostgreSQL sorts only rows with equal timestamps (`Incremental Sort` in the plan), so the index stays smaller.

**Partial expiry index** contains only active links that have an expiry date. When a link is marked `EXPIRED` it leaves the index, so the cleanup job never rereads old work. Redirects must still check `expires_at` themselves, because the job runs with a delay.

**`custom_domains (owner_id)`** serves the domain list and the foreign-key check.

### Indexes left out on purpose

| Not added | Reason |
|---|---|
| `url_mappings (short_code)` | Lookups always know the domain |
| `url_mappings (status)` | Few distinct values, so it filters poorly |
| `url_mappings (destination_url)` | No access pattern needs it |
| `click_events (domain_id, short_code, occurred_at)` | Reports read daily totals; this would slow the most write-heavy table |
| `url_analytics (date)` | No report spans all links by date yet |

A test, [engineering-audit.test.ts](../server/test/engineering-audit.test.ts), fails if a foreign key has no supporting index.

## Write overhead of each index

Every insert adds an entry to each matching index and records it in the write-ahead log (WAL). An update that changes an indexed column, or a column in a partial index's condition such as `status`, writes new entries to all indexes on that table.

Measured by inserting 50,000 rows into a 500,000-row copy of `url_mappings`, 3 runs each:

| Indexes | WAL per row | Added WAL | Time, 3 runs (ms) |
|---|---|---|---|
| Primary key only | 287 bytes | - | 483 / 475 / 449 |
| + owner index | 370 bytes | +83 (29%) | 622 / 593 / 810 |
| + partial expiry index | 298 bytes | +11 (4%) | 660 / 697 / 448 |
| + full expiry index (not used, comparison) | 356 bytes | +69 (24%) | 524 / 486 / 534 |
| Both real indexes | 380 bytes | +93 (32%) | 670 / 864 / 848 |

**How to read this:** WAL volume was identical in every run, so it is the reliable number. The times vary too much to rank the indexes. Only 10% of test links had an expiry date, which is why the partial index is so cheap. `full_page_writes` was off to isolate index cost, so normal WAL volume is higher.

Not measured: `custom_domains (owner_id)` and the unique indexes on email and hostname. Each adds one index entry per insert, on tables that are rarely written.

## EXPLAIN ANALYZE

PostgreSQL 17.12 on a laptop (Intel i5-1135G7, 8 GB RAM), 500,000 links, 1,000 owners, warm cache. These are single-query database timings. They exclude the network, Prisma and concurrent load, and were **not** measured on Neon. Run `npm run db:explain` to reproduce them.

| Query | Buffers | Execution time |
|---|---|---|
| Redirect lookup | 4 | 0.021 ms |
| Links by owner, first page | 25 | 0.051 ms |
| Links by owner, first page, **no index** | 8,727 | 53.402 ms |
| Links by owner, after 400 links, cursor | 26 | 0.063 ms |
| Links by owner, after 400 links, `OFFSET` | 494 | 1.204 ms |
| 30 days of analytics | 33 | 0.041 ms |
| 100 overdue links | 102 | 0.087 ms |
| 100 overdue links, **no index** | 8,695 | 58.028 ms |
| Custom domains by owner | 7 | 0.021 ms |

A buffer is one 8 KB page. Compare buffers first: they show the work done and vary less than time.

### Redirect lookup

```text
Index Scan using url_mappings_pkey on url_mappings  (actual time=0.011..0.011 rows=1 loops=1)
  Index Cond: ((domain_id = '...'::uuid) AND ((short_code)::text = 'c000777'::text))
  Buffers: shared hit=4
Execution Time: 0.021 ms
```

Both key columns appear in `Index Cond`, so PostgreSQL went straight to the row.

### Links by owner, next page with a cursor

```text
Limit  (actual time=0.052..0.054 rows=21 loops=1)
  ->  Incremental Sort
        Presorted Key: created_at
        ->  Index Scan using url_mappings_owner_id_created_at_idx  (rows=22 loops=1)
              Index Cond: ((owner_id = '...'::uuid) AND (created_at <= '2026-03-28 ...'))
              Filter: (... ROW(created_at, domain_id, short_code) < ROW(...))
              Rows Removed by Filter: 1
Execution Time: 0.063 ms
```

The cursor starts reading at the right place and stops after 22 rows. `OFFSET 400` read all 500 of the owner's links. The gap grows with page depth.

### Overdue links

```text
Limit  (actual time=0.006..0.078 rows=100 loops=1)
  ->  Index Scan using url_mappings_active_expires_at_idx  (rows=100 loops=1)
        Index Cond: (expires_at <= now())
```

There is no `status` filter in the plan, because the partial index already guarantees it. The query must write `status = 'ACTIVE'` as a literal. With a parameter, PostgreSQL may be unable to prove that the index applies.

## Deletion behavior

| Deleting | Effect | Why |
|---|---|---|
| A user with domains or links | Blocked | Public links must not vanish as a side effect |
| A domain with links | Blocked | Same reason |
| A link, normally | `status = 'DELETED'` | The row remains, so the code cannot be given to someone else |
| A link, physically | Daily totals are deleted; raw clicks remain | Totals are meaningless without the link |
| A user's idempotency keys | Deleted with the user | Temporary data |

Closing an account will need an explicit process that handles links and domains first.

**Why `click_events` has no foreign key:** each insert would look up the parent link and take a `FOR KEY SHARE` lock on it. For a viral link, all of those would hit one row. We accept that a click can refer to a missing link.

## Data types

| Choice | Reason |
|---|---|
| `TIMESTAMPTZ(3)` | Stores an unambiguous instant. Milliseconds match JavaScript's `Date`, so cursors do not lose precision |
| `DATE` for analytics | A UTC calendar day, not an instant |
| `COLLATE "C"` on `short_code` | Case-sensitive byte comparison that does not depend on server locale |
| UUIDv7 for user and domain IDs | Roughly time-ordered, so inserts stay near the end of the index |
| `BIGINT` click counts | Avoids the 2.1 billion limit of `INTEGER` |
| `CHECK` constraints | Protect status codes, code format, URL length and lowercase names from any writer |

`version` starts at 1 and increases with every update. An update must name the version it read, so two people editing the same link cannot silently overwrite each other.

## Connections and Neon

| Variable | Neon endpoint | Used by |
|---|---|---|
| `DATABASE_URL` | Pooled (`-pooler`) | Application, seed |
| `DATABASE_URL_UNPOOLED` | Direct | Migrations, which need session-level locks |

[client.ts](../packages/database/src/client.ts) uses a standard PostgreSQL pool because Express is a long-running process. Limit `poolMax` so that instances multiplied by pool size stays within the database's limits.

## Commands

```bash
npm install
neon env pull          # writes connection strings to .env.local; add JWT_SECRET yourself
npm run db:generate
npm run db:migrate
npm run db:seed        # optional demo data
npm test               # starts a temporary PostgreSQL; no setup needed
npm run db:explain     # plans and index costs on a temporary PostgreSQL
```
