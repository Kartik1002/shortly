# Engineering Decision Log

Why Shortly is built the way it is. One entry per important decision, updated when the related feature lands.

**Status values**

| Status | Meaning |
|---|---|
| Proposed | Recommended, not approved, no code exists |
| Accepted | Approved, not implemented yet |
| Implemented | In the codebase, with file paths and verification |
| Superseded | Replaced by a later decision (linked) |

Only describe a decision as something you *did* in an interview once it is **Implemented**.

## Decision register

| ID | Decision | Recommendation | Feature | Status |
|---|---|---|---|---|
| DEC-001 | Short-code generation | Random 7-char base62, insert and retry on conflict | F3 | Implemented |
| DEC-002 | Primary key of links: `short_code` alone | Replaced before any code was written | F1 | Superseded by DEC-014 |
| DEC-003 | Local environment | Tests and benchmarks start temporary PostgreSQL 18 and Redis-compatible servers without Docker | F0 | Implemented |
| DEC-004 | Data access | Prisma for CRUD and conflict-safe inserts; parameterized raw SQL for keyset pagination, expiry and ID leases | F1 | Implemented |
| DEC-005 | Session model | 15-minute JWT access token plus rotating refresh token, stored hashed | F2 | Token verification implemented; login proposed |
| DEC-006 | Idempotent creation | `Idempotency-Key` header, PK `(owner_id, key)`, same transaction as the URL insert | F4 | Proposed |
| DEC-007 | Redirect status | `302` by default, `307` optional, with `Cache-Control: no-store` | F5 | Implemented |
| DEC-008 | Pagination | Keyset cursor on `(created_at, domain_id, short_code)` | F6 | Implemented |
| DEC-009 | Caching strategy | Cache-aside, TTL with jitter, negative caching, per-process coalescing | F8 | Implemented |
| DEC-010 | Rate limiting | Token bucket in Redis, atomic through Lua; per-route failure policy | F9 | Proposed |
| DEC-011 | Click pipeline | Redis Streams, separate worker process, batch writes | F10 | Proposed |
| DEC-012 | Reliable cache invalidation | Transactional outbox for URL changes (not for clicks) | F11 | Proposed |
| DEC-013 | Partitioning | Measured experiment with hash partitions and virtual buckets, not a production default | F13 | Proposed |
| DEC-014 | Primary key of links | `(domain_id, short_code)` | F1 | Implemented |
| DEC-015 | Click events | No foreign key and no secondary index | F1 | Implemented |
| DEC-016 | Second generator | Leased ID ranges scrambled with FF1 | F3 | Prototype |
| DEC-017 | Cache invalidation | Versioned marker instead of `DEL` | F8 | Implemented |
| DEC-018 | Express on Neon Functions | Loopback adapter around the normal Express app | F16 | Deployed 2026-12-31, without Redis |

Full entries are added when a feature is designed.

---

### Decision ID: DEC-001

**Status:** Implemented

**Feature:** Short-code generation

**Problem:**
Every URL needs a short, unique code, even when many requests create URLs at the same moment.

**Context:**
The code is the public identity of a link. A duplicate would send visitors to the wrong site. A predictable code would let anyone walk through other users' links.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Random base62 + unique constraint + retry | Simple, unpredictable, no coordination | Collisions grow as the space fills |
| Database sequence encoded in base62 | No collisions, shortest codes | Enumerable; the sequence is a central dependency |
| Sequence passed through a reversible permutation | No collisions, looks random | Still a central counter; obfuscation is not security |
| Truncated hash of the URL | Same URL gives the same code | Still collides; two users would share one code |
| Snowflake-style ID | No central counter | About 11 base62 characters; needs worker IDs and clock handling |
| Pre-generated key pool | No collisions at request time | Extra service, storage and key-leasing logic |

**Decision made:**
Seven random base62 characters from a cryptographically secure generator. PostgreSQL's unique constraint decides whether a code is free. On conflict, generate a new code, up to 5 attempts.

**Reason for selection:**
62^7 is about 3.52 trillion codes per domain. The chance that one insert collides is `existing codes / 62^7`:

| Existing URLs on the domain | Collision chance per insert |
|---|---|
| 1 million | 0.00003% |
| 1 billion | 0.03% |
| 100 billion | 2.8% |
| 1 trillion | 28% |

These are calculated values, not measurements.

**Implementation:**
- Generator: [secure-random-generator.ts](../app/server/src/modules/short-code/secure-random-generator.ts)
- Retry: [insert-with-unique-code.ts](../app/server/src/modules/short-code/insert-with-unique-code.ts)
- Insert: `insertIfAbsent` in [prisma-url-mapping-repository.ts](../packages/database/src/repositories/prisma-url-mapping-repository.ts)

Prisma's `skipDuplicates` produces `INSERT ... ON CONFLICT DO NOTHING RETURNING ...`. No returned row means the code was taken.

This matters because a raised unique violation aborts the surrounding PostgreSQL transaction, so a plain retry inside it would fail.

Verified by a test in which 50 concurrent creations all try the same code first. All 50 succeed with different codes.

When custom aliases are added, a conflict should return `409` instead of retrying.

**Trade-offs:**
Insert cost is not perfectly constant, and random keys land all over the B-tree, which gives worse cache locality than sequential keys.

**Scalability implications:**
Any server can generate codes without talking to the others. The conflict check only needs the shard that owns the code.

**Alternative at larger scale:**
Yes, it would change. Move to 8 characters (about 218 trillion codes) well before the space gets crowded. At 1 trillion URLs the chance drops to about 0.46% per insert. Old 7-character codes keep working.

**Interview question:**
How do you generate unique short codes under concurrent traffic?

**Interview answer:**
"I generate seven random base62 characters and let a unique constraint in PostgreSQL decide whether the code is free. I don't check first and insert later, because two requests could both see the code as available. If the insert conflicts, I generate another code. With a billion URLs, only about 0.03% of inserts would need a retry."

**Follow-up questions:**
- The birthday paradox predicts a collision after roughly 2 million codes. Why is that acceptable?
- What do you do if all five attempts fail?
- Why not use `Math.random()`?
- How can `randomByte % 62` produce a biased distribution?

**My understanding:**
Picking a code is like picking a random locker. Looking first and then walking over is unsafe, because someone can take it in between. Instead, everyone tries the lock directly and the database lets exactly one person in. The birthday paradox says that *some* collision will happen early. It does not say collisions are frequent, and each one costs only a retry.

---

### Decision ID: DEC-014

**Status:** Implemented. Supersedes DEC-002, which proposed `short_code` alone.

**Feature:** Database schema

**Problem:**
What uniquely identifies a link when customers can bring their own domains?

**Context:**
Two companies may both want `/sale`. The redirect is the hottest query, and it always knows both the hostname and the code.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| `(domain_id, short_code)` | One index for lookup and uniqueness; same code allowed on several domains | Wider key, repeated in child tables |
| `short_code` alone | Smallest key | A code could be used only once across all domains |
| `id` plus unique `(domain_id, short_code)` | Small foreign keys | A second unique index on every insert |

**Decision made:**
Composite primary key `(domain_id, short_code)`.

**Reason for selection:**
It matches the real identity of a link and the hottest query.

**Implementation:**
[schema.prisma](../packages/database/prisma/schema.prisma) and the initial [migration.sql](../packages/database/prisma/migrations/20261231000000_init/migration.sql). A lookup among 500,000 links read 4 buffers.

**Trade-offs:**
Codes cannot be renamed. Shortly's own domain needs a real row, because key columns cannot be null. Before reading PostgreSQL, a redirect must turn the hostname into a `domain_id`, which should be cached.

**Scalability implications:**
Every redirect knows the full key, so hashing both columns would route it to one shard. Listing links by owner would need another table or a query to every shard.

**Alternative at larger scale:**
Keep the identity but shard by a hash of both columns. Sharding by `domain_id` alone would put all platform links on one shard.

**Interview question:**
Why did you choose a composite primary key?

**Interview answer:**
"A short code is only unique within a domain, so the domain and code together identify a link. That is also exactly what a redirect knows, so one index gives me the lookup and the uniqueness guarantee. I put the domain first, which also supports its foreign key. The trade-off is a wider key in the analytics table."

**Follow-up questions:**
- Can this index find a code when the domain is unknown?
- Why not shard by `domain_id`?
- What would change with a surrogate ID?

**My understanding:**
A house number is only unique within a street. "12" means nothing alone, but "12, Park Street" identifies one house. The street is the domain and the number is the code.

---

### Decision ID: DEC-015

**Status:** Implemented

**Feature:** Click events

**Problem:**
How strictly should raw clicks be tied to their link?

**Context:**
Clicks will be the most frequent writes, and one viral link can receive many at once.

**Options considered:** Foreign key plus index; foreign key only; neither.

**Decision made:**
No foreign key and no secondary index. The only index is the primary key on the event ID.

**Reason for selection:**
A foreign key makes each insert look up and lock the parent link. Reports read daily totals, so an index on raw clicks has no user yet.

**Implementation:**
`ClickEvent` in [schema.prisma](../packages/database/prisma/schema.prisma). The producer creates the ID, so a repeated delivery is rejected as a duplicate.

**Trade-offs:**
A click may refer to a missing link, and ad hoc queries on raw clicks will scan the table.

**Scalability implications:**
Inserts stay cheap. Deleting old clicks row by row will become slow.

**Alternative at larger scale:**
Partition by time, so old data is removed by dropping a partition. The primary key would then have to include `occurred_at`. Later, move clicks to an analytical database.

**Interview question:**
Why is there no foreign key on your click table?

**Interview answer:**
"Every insert would have to check and lock the parent link, and for a viral link that is always the same row. Clicks are analytics data, so I accept a rare orphan in exchange for cheaper writes. I kept foreign keys on links and domains, where correctness matters more."

**Follow-up questions:**
- Does a foreign key block other inserts, or only deletes and key changes?
- URL creation also locks the shared platform-domain row. Why is that acceptable?
- How would you find orphans?

**My understanding:**
A foreign key is a guard who checks every entry. That is worth it for important records, but not for a turnstile counting a crowd.

---

### Decision ID: DEC-016

**Status:** Prototype. Not used as the default.

**Feature:** Short-code generation

**Problem:**
How could we avoid collisions between generated codes without calling the database for each one?

**Context:**
This matters only if random collisions become frequent.

**Options considered:** One sequence call per code; leased blocks; leased blocks with a keyed permutation.

**Decision made:**
Lease blocks from a database counter and scramble IDs with FF1, a NIST-specified format-preserving cipher.

**Reason for selection:**
Leasing removes most database calls. FF1 hides ID order without inventing cryptography.

**Implementation:**
[leased-range-id-generator.ts](../app/server/src/modules/short-code/leased-range-id-generator.ts) and [prisma-id-range-store.ts](../packages/database/src/repositories/prisma-id-range-store.ts). Details and limitations are in [short-code-generation.md](short-code-generation.md).

**Trade-offs:**
Adds a counter and a secret key. Crashes waste IDs. The unique constraint and retry are still needed.

**Scalability implications:**
A larger block means fewer database writes but more waste per crash.

**Alternative at larger scale:**
Give each region its own large range, so regions do not need to coordinate.

**Interview question:**
How can several servers generate unique IDs without calling the database every time?

**Interview answer:**
"Each server reserves a block, for example 1,000 IDs, with one atomic update, then uses it from memory. If the server crashes, the rest of the block is wasted, which is fine because we need unique IDs, not consecutive ones. I built this as a prototype, but random codes are simpler and collisions are still rare at our size."

**Follow-up questions:**
- What happens if the lease runs inside a transaction that rolls back?
- What happens to the counter when a backup is restored?
- Why is base62 encoding alone not enough to hide the order?

**My understanding:**
It is like handing each cashier a roll of numbered tickets. They need not ask for every number, and nobody minds if a roll is thrown away half used.

---

### Decision ID: DEC-009

**Status:** Implemented

**Feature:** Redirect cache

**Problem:**
Every redirect of a popular link repeats the same database read.

**Context:**
Redirects are read far more often than links change.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Cache-aside | Simple; works without Redis | First request is slow; needs invalidation |
| Write-through | Cache is warm after a write | Stores links nobody visits; writes depend on Redis |
| In-process memory only | Fastest | Each server has its own copy to invalidate |

**Decision made:**
Cache-aside in Redis, with a TTL, negative caching and request coalescing.

**Reason for selection:**
Redis stays optional. If it fails, the same code path reads PostgreSQL.

**Implementation:**
[url-cache](../app/server/src/modules/url-cache). Details in [caching.md](caching.md).

**Trade-offs:**
Redirects are eventually consistent, and there is one more system to run.

**Scalability implications:**
Repeated reads move from PostgreSQL to Redis. A single very hot link still lives on one Redis node.

**Alternative at larger scale:**
Add a very short in-process cache for hot links, or answer at the network edge.

**Interview question:**
How did you add caching without making Redis a point of failure?

**Interview answer:**
"The cache never throws. Any Redis error counts as a miss, and we read PostgreSQL. Commands time out after 100 milliseconds and are not queued while Redis is down. I tested it with Redis down and with a Redis that accepts commands but does not answer."

**Follow-up questions:**
- What happens to PostgreSQL when Redis suddenly fails under load?
- Why does the health check ignore Redis?
- Why coalesce per process and not with a Redis lock?

**My understanding:**
Redis is a notepad next to the filing cabinet. It saves walking, but if the notepad is lost, the cabinet still has everything.

---

### Decision ID: DEC-017

**Status:** Implemented

**Feature:** Cache invalidation

**Problem:**
A slow reader can store an old value just after the cache was cleared.

**Context:**
The visitor would then be sent to the old destination until the TTL ends.

**Options considered:** `DEL`; `DEL` twice with a delay; a versioned marker.

**Decision made:**
Replace the entry with `<version>|stale` for 30 seconds, and refuse older writes with a Lua script.

**Reason for selection:**
The marker keeps the version, so old writes can be recognized. A second delayed delete depends on guessing the delay.

**Implementation:**
`SET_UNLESS_OLDER` in [redis-url-cache.ts](../app/server/src/modules/url-cache/redis-url-cache.ts). When we replaced the marker with `DEL` as an experiment, the test for late writes failed as expected.

**Trade-offs:**
A read slower than 30 seconds can still store an old value. A lost invalidation is not retried.

**Scalability implications:**
Each write touches one key, so it also works on Redis Cluster.

**Alternative at larger scale:**
Send invalidations through an outbox (F11), so that a crash cannot lose them.

**Interview question:**
How do you stop stale data from returning after you invalidate a cache?

**Interview answer:**
"Deleting the key isn't enough, because a request that already read the old row can write it back. Each link has a version number. When it changes, I store a marker with the new version, and a Lua script rejects writes with an older one."

**Follow-up questions:**
- Why must the check and write be one step?
- What happens if Redis is down during the update?

**My understanding:**
If I only erase a whiteboard, someone with old notes can write the old text again. If I write "version 2 is coming", they see that their notes are out of date.

---

### Decision ID: DEC-018

**Status:** Deployed on 2026-12-31 without Redis. Create, read, list, redirect, update and delete were checked on the live URL.

**Feature:** Running on Neon Functions

**Problem:**
Neon Functions call a web-standard `fetch(request)` handler. Express needs Node's own request and response objects.

**Context:**
Express is a project requirement, and the same app should also run as a normal server.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Pass requests to Express over a private loopback server | Express sees ordinary HTTP; about 50 lines | A small extra hop; response streaming is not tested |
| Rewrite with Hono | Native fit | Drops Express |
| Imitate Node's request objects | No extra hop | Easy to get subtly wrong |

**Decision made:**
Loopback adapter, used only by the Neon entry point.

**Reason for selection:**
The application stays unchanged, and the adapter is easy to delete.

**Implementation:**
[fetch-adapter.ts](../app/server/src/shared/fetch-adapter.ts), [api.mts](../app/server/neon/api.mts), [neon.ts](../neon.ts)

**Trade-offs:**
Request bodies are read into memory. That is fine for a 16 KB limit, not for uploads. Neon offers no Redis, so it needs an external one or runs without a cache.

**Scalability implications:**
Each isolate has its own pool of 5 connections and its own coalescing.

**Alternative at larger scale:**
Run the normal Node server on a container host close to Redis.

**Interview question:**
How did you run Express on a platform that doesn't support it directly?

**Interview answer:**
"The platform passes web-standard requests and Express expects Node ones. I wrote a small adapter that sends each request to Express over a local connection. The app didn't change, so I can still run it as a normal server."

**Follow-up questions:**
- Why must the adapter keep the original `Host` header?
- What does the extra hop cost?

**My understanding:**
It is a plug adapter: neither the wall socket nor the device changes.

---

## Entry template

```markdown
### Decision ID: DEC-XXX

**Status:** Proposed | Accepted | Implemented | Superseded by DEC-XXX
**Feature:**
**Problem:**
**Context:**
**Options considered:**
**Decision made:**
**Reason for selection:**
**Implementation:** (file paths, migrations, SQL)
**Trade-offs:**
**Scalability implications:**
**Alternative at larger scale:**
**Interview question:**
**Interview answer:**
**Follow-up questions:**
**My understanding:**
```
