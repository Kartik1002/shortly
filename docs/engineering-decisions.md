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
| DEC-005 | Session model | 15-minute JWT access token plus rotating refresh token, stored hashed | F2 | Implemented and tested locally, not deployed |
| DEC-006 | Idempotent creation | `Idempotency-Key` header, PK `(owner_id, key)`, same transaction as the URL insert | F4 | Implemented and tested locally, not deployed |
| DEC-007 | Redirect status | `302` by default, `307` optional, with `Cache-Control: no-store` | F5 | Implemented |
| DEC-008 | Pagination | Keyset cursor on `(created_at, domain_id, short_code)` | F6 | Implemented |
| DEC-009 | Caching strategy | Cache-aside, TTL with jitter, negative caching, per-process coalescing | F8 | Implemented |
| DEC-010 | Rate limiting | Token bucket in Redis, atomic through Lua; per-route failure policy | F9 | Implemented and tested locally, not deployed |
| DEC-011 | Click pipeline | Redis Streams, separate worker process, batch writes | F10 | Implemented and tested locally, not deployed |
| DEC-012 | Reliable cache invalidation | Transactional outbox for URL changes (not for clicks) | F11 | Proposed |
| DEC-013 | Partitioning | Measured experiment with hash partitions and virtual buckets, not a production default | F13 | Proposed |
| DEC-014 | Primary key of links | `(domain_id, short_code)` | F1 | Implemented |
| DEC-015 | Click events | No foreign key and no secondary index | F1 | Implemented |
| DEC-016 | Second generator | Leased ID ranges scrambled with FF1 | F3 | Prototype |
| DEC-017 | Cache invalidation | Versioned marker instead of `DEL` | F8 | Implemented |
| DEC-019 | Password hashing | scrypt from Node.js, N=2^15, r=8, p=3 | F2 | Implemented and tested locally, not deployed |
| DEC-020 | Browser to API | Next.js forwards `/api/*` to Express; no direct cross-site calls | F15 | Implemented and tested locally, not deployed |
| DEC-021 | Hosting of API and worker | Render for API, worker and Redis | F16 | Superseded by DEC-023; kept as an alternative |
| DEC-022 | Scale Lab | Separate package that runs in the browser | F13 | Implemented and tested locally, not deployed |
| DEC-023 | Website and API in one Vercel project | Vercel Services; clicks are stored after the response | F16 | Built and tested locally, not deployed |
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
- Generator: [secure-random-generator.ts](../server/src/modules/short-code/secure-random-generator.ts)
- Retry: [insert-with-unique-code.ts](../server/src/modules/short-code/insert-with-unique-code.ts)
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
Because daily totals do have a foreign key, a click on a missing link fails in the worker and becomes a dead letter. Ad hoc queries on raw clicks will scan the table.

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
[leased-range-id-generator.ts](../server/src/modules/short-code/leased-range-id-generator.ts) and [prisma-id-range-store.ts](../packages/database/src/repositories/prisma-id-range-store.ts). Details and limitations are in [short-code-generation.md](short-code-generation.md).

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
[url-cache](../server/src/modules/url-cache). Details in [caching.md](caching.md).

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
`SET_UNLESS_OLDER` in [redis-url-cache.ts](../server/src/modules/url-cache/redis-url-cache.ts). When we replaced the marker with `DEL` as an experiment, the test for late writes failed as expected.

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
[fetch-adapter.ts](../server/src/shared/fetch-adapter.ts), [api.mts](../server/neon/api.mts), [neon.ts](../neon.ts)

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

### Decision ID: DEC-005

**Status:** Implemented and tested locally, not deployed

**Feature:** Login sessions

**Problem:**
A signed token cannot be taken back. A long life is dangerous if it is stolen; a short life logs people out all the time.

**Context:**
The website is a browser app, and every API request must be authorized quickly.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Short access token + rotating refresh token | Fast checks, real logout, detects stolen tokens | More moving parts |
| Session ID checked in the database | Simple, instant logout | A database read for every request |
| One JWT for several days | Least code | Logout cannot stop a stolen token |

**Decision made:**
A 15-minute JWT in browser memory, and a 30-day refresh token in an `HttpOnly`, `SameSite=Strict` cookie. Each refresh token works once.

**Reason for selection:**
Requests need no database read, and a session can still be ended. We store one row per login with the hash of its **current** token. The token contains the session ID, so any older token is recognized as reused.

**Implementation:**
[auth.service.ts](../server/src/modules/auth/auth.service.ts), [prisma-user-repositories.ts](../packages/database/src/repositories/prisma-user-repositories.ts), table `sessions`. Rotation is one `UPDATE ... WHERE token_hash = $old`, so only one of two parallel requests can win.

**Trade-offs:**
After logout, an access token still works for up to 15 minutes. Two tabs can send the same token at once, so within 10 seconds of a rotation we answer 409 instead of ending the session. A thief gets nothing in that window either. If the answer to a refresh is lost, the person must log in again.

**Scalability implications:**
One small write per user every 15 minutes, and none for normal requests.

**Alternative at larger scale:**
Asymmetric keys, so other services can verify tokens without knowing the signing secret.

**Interview question:**
How do you log a user out when JWTs are stateless?

**Interview answer:**
"The access token lives for only 15 minutes. Behind it is a refresh token that I can revoke in the database. Each refresh token works once, so if an old one comes back, I know someone copied it and I end the session."

**Follow-up questions:**
- Why is a fast hash fine for refresh tokens but not for passwords?
- What can an attacker do with script access to the page?
- Why `SameSite=Strict`?

**My understanding:**
The access token is a day ticket. The refresh token is a numbered coat check: once a number has been used, a second person showing it is suspicious.

---

### Decision ID: DEC-006

**Status:** Implemented and tested locally, not deployed

**Feature:** Idempotent creation

**Problem:**
A client sends a request, the connection breaks, and it does not know whether the link was created.

**Context:**
Retries can arrive while the first request is still running.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Key and link in one database transaction | Exactly one link, no extra system | Waiting duplicates hold a connection |
| Key in Redis with `SETNX` | Fast | Redis and PostgreSQL can disagree after a crash |
| Same URL returns the same link | No key needed | People may want two links to one page |

**Decision made:**
Optional `Idempotency-Key` header. The key, the link and the saved response commit together.

**Reason for selection:**
PostgreSQL already solves the hard part: a second insert of the same key waits until the first transaction ends.

**Implementation:**
[prisma-idempotency-store.ts](../packages/database/src/repositories/prisma-idempotency-store.ts). A hash of the request detects a key that is reused for something else (422).

**Trade-offs:**
Failed requests are not remembered, so an alias that was taken is checked again. Keys are valid for 24 hours.

**Scalability implications:**
One more row per creation, deleted by the hourly clean-up.

**Alternative at larger scale:**
Reject waiting duplicates at once with 409 instead of letting them hold a connection.

**Interview question:**
Twenty identical requests arrive together. How do you create only one link?

**Interview answer:**
"They all try to insert the same idempotency key. PostgreSQL lets one through, and the others wait on the unique index. When the first commits, they see the key exists and return its saved response. I tested it with 20 parallel requests."

**Follow-up questions:**
- What happens if the first request fails?
- Which isolation level do you use?
- Why hash the request?

**My understanding:**
It is like a cloakroom ticket: whoever comes back with the same number gets the same coat, not a second one.

---

### Decision ID: DEC-010

**Status:** Implemented and tested locally, not deployed

**Feature:** Rate limiting

**Problem:**
One caller must not use up the service or guess passwords.

**Context:**
Several API processes must share one limit, and Redis can fail.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Token bucket in Redis with Lua | Allows short bursts, exact, one round trip | Needs Redis |
| Fixed window counter | Simplest | Up to twice the limit around the window edge |
| In memory only | No dependency | Every process allows the full limit |

**Decision made:**
Token bucket in Redis. Limits by plan for users and by IP address for everyone else. Logins are also limited per account.

**Reason for selection:**
Reading and updating the bucket must be one step, or two requests could spend the same token. Redis runs a Lua script as one step.

**Implementation:**
[rate-limiter.ts](../server/src/modules/rate-limit/rate-limiter.ts), [rate-limit.ts](../server/src/middleware/rate-limit.ts)

**Trade-offs:**
When Redis fails we count per process: weaker limits, but no outage. Someone can use up the login limit of another person's account and delay their login for some minutes.

**Scalability implications:**
One Redis call per API request. Redirects are excluded to keep them fast.

**Alternative at larger scale:**
Limit by address at the CDN, before requests reach the application.

**Interview question:**
Should a rate limiter fail open or closed?

**Interview answer:**
"I chose something in between. If Redis is down, each server counts in its own memory. The limits are weaker but still exist, and customers don't notice the outage."

**Follow-up questions:**
- How does a token bucket differ from a fixed window?
- How can clients fake their IP address?
- Why limit logins per account as well?

**My understanding:**
Each caller has a jar that slowly fills with coins, and every request costs one.

---

### Decision ID: DEC-011

**Status:** Implemented and tested locally, not deployed

**Feature:** Click pipeline

**Problem:**
Count every click without making visitors wait, and without counting twice.

**Context:**
Clicks come in bursts, often for one link. Redis is already part of the system.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Redis Streams + worker | Tracks unfinished messages, no new system | Limited by Redis memory |
| Update a counter during the redirect | Simple | Adds a write to every redirect; a row lock on hot links |
| Redis Pub/Sub | Very simple | Messages are lost when nobody listens |
| Kafka | Long storage, very high volume | Another system to run |

**Decision made:**
Redis Stream with a consumer group, a separate worker process, and batches of up to 500 events.

**Reason for selection:**
Streams remember what was delivered but not finished, which is exactly what retries need.

**Implementation:**
[click-worker.ts](../server/src/modules/clicks/click-worker.ts), [prisma-click-event-repository.ts](../packages/database/src/repositories/prisma-click-event-repository.ts). Details: [analytics.md](analytics.md).

**Trade-offs:**
Clicks can be lost before Redis has them, because the redirect does not wait. After that, every event is processed at least once and counted once.

**Scalability implications:**
Several workers can share the stream. The limit is then how fast PostgreSQL accepts batches.

**Alternative at larger scale:**
Kafka with an analytical database.

**Interview question:**
What does at-least-once mean, and how do you avoid counting twice?

**Interview answer:**
"The queue may deliver a click again, for example after a crash. Every click has an ID. I insert it with ON CONFLICT DO NOTHING and add only newly inserted rows to the totals, in the same SQL statement. A repeated click changes nothing."

**Follow-up questions:**
- Why not exactly-once delivery?
- What is a dead-letter queue for?
- Why does a database outage not fill it?

**My understanding:**
The postman may ring twice, but I tick off each letter's number in a book, so I never count it again.

---

### Decision ID: DEC-019

**Status:** Implemented and tested locally, not deployed

**Feature:** Password hashing

**Problem:**
If the database leaks, passwords must be expensive to guess.

**Context:**
One of our hosts, Neon Functions, bundles code into a single file, which makes native packages difficult.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| scrypt, built into Node | No package, uses a lot of memory by design | Slightly behind Argon2id in recommendations |
| Argon2id | First recommendation of OWASP | Needs a native package on Node 22 |
| bcrypt | Well known | Uses little memory; ignores input after 72 bytes |

**Decision made:**
scrypt with N=2^15, r=8, p=3 and a random salt per password.

**Reason for selection:**
It is one of OWASP's recommended settings and needs 32 MB per attempt.

**Implementation:**
[password.ts](../server/src/modules/auth/password.ts). The settings are stored with each hash, so they can be raised later. For unknown emails the same work is done, so response times do not reveal accounts.

**Trade-offs:**
Each login uses noticeable CPU and memory. Registration still reveals that an email is taken; avoiding this needs email verification.

**Scalability implications:**
Many logins at once compete for Node's 4 background threads.

**Alternative at larger scale:**
A separate login service or an identity provider.

**Interview question:**
Why not SHA-256 for passwords?

**Interview answer:**
"SHA-256 is made to be fast, so an attacker can try billions of guesses. Scrypt is slow and needs memory on purpose. For my refresh tokens I do use SHA-256, because they are 256 random bits and cannot be guessed."

**Follow-up questions:**
- What does a salt prevent?
- How would you raise the cost for existing users?

**My understanding:**
A password hash should be a heavy door: fine to open once, exhausting to open a billion times.

---

### Decision ID: DEC-020

**Status:** Implemented and tested locally, not deployed

**Feature:** Website

**Problem:**
The website and the API live on different domains, but the login cookie must be safe and must work.

**Context:**
Browsers increasingly block cookies from other sites. `vercel.app` and `onrender.com` are different sites.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Next.js forwards `/api/*` | First-party cookie, no CORS | One more hop; hides visitors' addresses from the API |
| Browser calls the API directly | Shortest path | Cookie is blocked unless both share a domain |
| Tokens in localStorage | No cookie | Any injected script can steal them |

**Decision made:**
The website forwards `/api/*` unchanged. It contains no business logic.

**Reason for selection:**
It works on free subdomains today. CORS is configured as well, for clients that call the API directly.

**Implementation:**
[next.config.ts](../client/next.config.ts), [api.ts](../client/lib/api.ts)

**Trade-offs:**
Limits by IP address become less exact behind two proxies. See [deployment.md](deployment.md).

**Scalability implications:**
API traffic from the website also passes through Vercel. Redirects do not.

**Alternative at larger scale:**
One custom domain with `app.` and `api.` subdomains and direct calls.

**Interview question:**
Why does your frontend proxy API calls?

**Interview answer:**
"My refresh token is in a cookie, and browsers block cookies from other sites. By forwarding API calls through the website, the browser sees a single site. The cookie works and I can keep it strict."

**Follow-up questions:**
- What is the difference between same-site and same-origin?
- When would you call the API directly?

**My understanding:**
The website is a receptionist who passes letters on without opening them.

---

### Decision ID: DEC-021

**Status:** Prepared, not deployed

**Feature:** Hosting

**Problem:**
The worker must run all the time, and the API needs Redis nearby.

**Context:**
The first deployment was on Neon Functions, which has neither.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Render | API, worker and Redis on one private network, described in one file | Paid plans for all three |
| Neon Functions | Next to the database, scales to zero | No Redis, no permanent worker, no reliable client address |
| Virtual server | Cheapest, full control | We maintain everything |

**Decision made:**
Render for the API, worker and Redis, in Singapore, close to the Neon database.

**Reason for selection:**
It fits the architecture without extra tools.

**Implementation:**
[render.yaml](../render.yaml), [deployment.md](deployment.md)

**Trade-offs:**
The configuration follows Render's documentation but has not been tried on Render.

**Scalability implications:**
API and worker can grow separately.

**Alternative at larger scale:**
Containers on a platform with autoscaling.

**Interview question:**
Why did you move away from serverless functions?

**Interview answer:**
"My click worker has to run all the time, and I need Redis for the cache and the queue. The function platform offered neither. So I prepared a move to a normal Node host."

**Follow-up questions:**
- When is serverless the better choice?

**My understanding:**
A taxi is great for single trips, but not for a bus line.

---

### Decision ID: DEC-022

**Status:** Implemented and tested locally, not deployed

**Feature:** Scale Lab

**Problem:**
Show how sharding behaves without pretending to run a huge database.

**Context:**
The simulation needs a lot of computing but no secrets and no stored data.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Pure functions in the browser | No server load, reacts at once, cannot affect real links | Limited to the visitor's computer |
| Simulation on the API | Same rule as other features | Anyone could make the server compute |
| Real sharded databases | Most realistic | Expensive and hard to repeat |

**Decision made:**
A separate package without dependencies, limited to 200,000 made-up records.

**Reason for selection:**
The website normally contains no logic of its own. This is a deliberate exception, because nothing here is business data.

**Implementation:**
[packages/scale-lab](../packages/scale-lab), [scale-lab.md](scale-lab.md)

**Trade-offs:**
It shows where data goes, not how fast anything is.

**Scalability implications:**
None for production, because the server does not use it.

**Alternative at larger scale:**
A real experiment with partitions in PostgreSQL (F13).

**Interview question:**
What happens when you go from four to five database servers?

**Interview answer:**
"With hash modulo server count, about 80 percent of the records have to move. If I put the hashes into fixed buckets and move whole buckets, only about 20 percent move, all to the new server. I built a simulator that shows this."

**Follow-up questions:**
- How do virtual buckets differ from a consistent-hash ring?
- Why do more shards not fix a hot link?

**My understanding:**
If every book's shelf depends on the number of shelves, one new shelf reshuffles the library. If books are in boxes, I only carry some boxes.

---

### Decision ID: DEC-023

**Status:** Built and tested locally, not deployed

**Feature:** Deployment

**Problem:**
The website and the API should be deployed together in one Vercel project. Vercel does not keep a normal process running between requests, but our click worker is such a process.

**Context:**
Redirects must not wait for analytics, and a click must be counted at most once.

**Options considered:**

| Option | Good | Bad |
|---|---|---|
| Store clicks after each response, daily job for leftovers | No extra process, reuses queue and worker code, fits the free plan's daily cron limit | A failed click may wait for the next redirect or the daily job |
| Vercel Daemon | The worker stays unchanged | Uses memory all day, even when idle; needs a container; public beta |
| Write clicks directly to PostgreSQL | No queue | A failed write loses the click; no batches for hot links |
| API and worker on Render | The original design | Two platforms, paid plans |

**Decision made:**
Two Vercel Services, one domain, and click storage after the response.

**Reason for selection:**
It keeps the guarantees of the queue without a process that runs and costs all day.

**Implementation:**
[vercel.json](../vercel.json), [vercel.ts](../server/src/vercel.ts), [background-clicks.ts](../server/src/modules/clicks/background-clicks.ts), [maintenance.routes.ts](../server/src/modules/maintenance/maintenance.routes.ts). Tests: [vercel.test.ts](../server/test/vercel.test.ts).

**Trade-offs:**
Vercel Services is in beta. Pages and short codes share one address space, so page names are reserved. Clean-up runs daily instead of hourly.

**Scalability implications:**
Each instance stores waiting clicks, and instances share the queue safely. With very high traffic, a permanent worker makes larger batches and fewer database writes.

**Alternative at larger scale:**
The permanent worker, as a daemon or on another host. Its code already exists.

**Interview question:**
How do you run background jobs on a serverless platform?

**Interview answer:**
"I send the redirect first and then use `waitUntil`, which keeps the function alive for work after the response. The click goes into a Redis Stream before I write it to PostgreSQL. If the write fails, the click is still in the stream, and the next request or a daily job picks it up."

**Follow-up questions:**
- What if the function stops before the click reaches Redis?
- When would you go back to a permanent worker?

**My understanding:**
There is no employee waiting in the back room any more. Each cashier puts the receipts away after the customer has left.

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
