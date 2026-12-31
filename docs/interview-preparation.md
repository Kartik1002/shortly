# Interview Preparation

Questions based on what Shortly actually does. Each feature gets full answers once its code exists, because every answer needs a real example from the repository.

## How to use this file

1. Answer the question aloud before reading the answer.
2. Open the referenced code and explain it without notes.
3. Try the follow-ups. If you get stuck, reread "My understanding" in [engineering-decisions.md](engineering-decisions.md).

Be precise about what is real:

| Situation | Say |
|---|---|
| Implemented | "I built..." |
| Benchmarked | "I measured..., on this setup" |
| Designed only | "At that scale, I would..." |

## Progress

| Feature | Questions | Full answers |
|---|---|---|
| F1 Schema and indexes | Listed | Started, 4 answers below |
| F2 Authentication | Listed | Started, 3 answers below |
| F3 Short codes | Listed | Started, 4 answers below |
| F4 Idempotency | Listed | Started, 2 answers below |
| F5 Redirect | Listed | Started, 2 answers below |
| F6 Link management | Listed | Started, 2 answers below |
| F8 Caching | Listed | Started, 6 answers below |
| F9 Rate limiting | Listed | Started, 2 answers below |
| F10-F12 Analytics and outbox | Listed | Started, 4 answers below; outbox not built |
| F13 Partitioning | Listed | 1 answer from the simulator |

## Initial question bank

### F1 Schema and indexes

- **L1:** What is a primary key? What does an index store?
- **L1:** Why PostgreSQL for this project?
- **L2:** Why is the primary key `(domain_id, short_code)`?
- **L2:** Why does column order matter in `(owner_id, created_at)`?
- **L2:** When would PostgreSQL ignore an index and scan the table?
- **L3:** What becomes slow first at one billion links?

### F2 Authentication

- **L1:** What is inside a JWT, and is it encrypted?
- **L2:** How do you log a user out when JWTs are stateless?
- **L2:** Why store refresh tokens as hashes? How does rotation detect theft?
- **L3:** How do you rotate signing keys across many servers?

### F3 Short codes

- **L1:** Why base62? How many codes do seven characters give?
- **L2:** Two requests generate the same code at the same time. What happens inside PostgreSQL?
- **L2:** Why not hash the URL?
- **L3:** How does generation change at one trillion links?

### F4 Idempotency

- **L1:** What does idempotent mean? Is `POST` idempotent?
- **L2:** Two requests with the same key arrive together. Walk through the transaction.
- **L2:** What does Read Committed guarantee here, and what does it not?
- **L3:** How would this work with several regions?

### F5 Redirect

- **L1:** What is the difference between `301` and `302`?
- **L2:** Which database operations happen during one redirect?
- **L2:** When do you return `404` and when `410`?
- **L3:** How would you serve redirects worldwide with low latency?

### F6 Link management

- **L1:** Why is `OFFSET` slow on deep pages?
- **L2:** Why does the cursor need a tie-breaker?
- **L2:** How do you stop one user from editing another user's link?
- **L3:** How do you list a user's links when data is sharded by link key?

### F8 Caching

- **L1:** What is cache-aside?
- **L2:** Update the database first or delete the cache first? Why?
- **L2:** What is a cache stampede, and how do you reduce it?
- **L2:** What happens when Redis is down? What if it is only slow?
- **L3:** One link gets most of the traffic. What do you do?

### F9 Rate limiting

- **L1:** How does a token bucket work?
- **L2:** Why must the check and update be atomic?
- **L2:** Should the limiter fail open or closed?
- **L3:** How do you apply one limit across regions?

### F10-F12 Analytics and outbox

- **L1:** Why not increment a counter during the redirect?
- **L2:** What does at-least-once delivery mean? How do you avoid double counting?
- **L2:** What happens when clicks arrive faster than the worker can write?
- **L2:** Why use an outbox for link updates but not for clicks?
- **L3:** When would you replace Redis Streams with Kafka?

### F13 Partitioning

- **L1:** What is the difference between partitioning and sharding?
- **L2:** What breaks when `hash % 4` becomes `hash % 5`?
- **L2:** How do virtual buckets differ from a consistent-hash ring?
- **L3:** Does hashing solve a hot key? (No. One key still lives in one place.)
- **L3:** How do you move a bucket between nodes without downtime?

## F1 Schema and indexes: answers

### LEVEL 1

#### Q: What does an index do, and what does it cost?

**Short answer:** "An index is a sorted structure that lets the database find rows without reading the whole table. In return, every insert must also update the index."
**Detailed explanation:** A B-tree narrows the search at each level. Without an index on owner, PostgreSQL had to check all 500,000 links to find one owner's 500.
**Example from our code:** `@@index([ownerId, createdAt(sort: Desc)])` in [schema.prisma](../packages/database/prisma/schema.prisma).
**SQL or code snippet:** `CREATE INDEX ... ON url_mappings (owner_id, created_at DESC);`
**Trade-offs:** On my laptop, the first page went from 8,727 buffers to 25. The index adds 83 bytes of WAL per insert.
**Follow-up questions:** When would PostgreSQL ignore an index? What is a buffer?

### LEVEL 2

#### Q: Why does column order matter in a composite index?

**Short answer:** "The index is sorted by the first column, then the second. I put the owner first because I filter by owner, then the date because I sort by it."
**Detailed explanation:** With the owner fixed, the rows are already in date order, so PostgreSQL reads 21 and stops. With the date first, one owner's links would be spread through the index.
**Example from our code:** `listByOwner` in [prisma-url-mapping-repository.ts](../packages/database/src/repositories/prisma-url-mapping-repository.ts).
**SQL or code snippet:** `WHERE owner_id = $1 ORDER BY created_at DESC, domain_id DESC, short_code DESC LIMIT 21`
**Trade-offs:** This index does not help a query that filters only by date.
**Follow-up questions:** Why are the tie-breakers not in the index? What is an incremental sort?

#### Q: What is a partial index, and why did you use one?

**Short answer:** "It indexes only the rows that match a condition. My expiry job only needs active links with an expiry date, so I index only those."
**Detailed explanation:** Once a link is marked expired, it leaves the index. The job never rereads finished work.
**Example from our code:** `markExpired` in the same repository.
**SQL or code snippet:** `CREATE INDEX ... (expires_at) WHERE status = 'ACTIVE' AND expires_at IS NOT NULL;`
**Trade-offs:** It cost 11 bytes of WAL per insert instead of 69 for a full index, with 10% of links expiring. The query must contain the matching condition.
**Follow-up questions:** Why is `status = 'ACTIVE'` a literal? If the job is late, does an expired link still redirect? (It must not: the redirect has to check the date itself.)

### LEVEL 3

#### Q: What becomes slow first at one billion links?

**Short answer:** "I would expect memory to be the first problem. When the indexes no longer fit in RAM, lookups for random codes start reading from disk."
**Detailed explanation:** My primary-key index was 25 MB for 500,000 links. Scaled linearly, that is about 50 GB at one billion. This is an estimate, not a test.
**Example from our code:** Index sizes in [the saved output](evidence/2026-12-31-query-plans.txt).
**SQL or code snippet:** `SELECT pg_size_pretty(pg_relation_size('url_mappings_pkey'));`
**Trade-offs:** More RAM and a cache for popular links are simpler than sharding, so I would try them first.
**Follow-up questions:** Why do random codes make caching index pages harder? What would make you shard?

## F3 Short codes: answers

### LEVEL 1

#### Q: Why base62 and seven characters?

**Short answer:** "Base62 uses digits and letters, which are safe in a URL. Seven characters give about 3.5 trillion codes per domain."
**Detailed explanation:** Each position has 62 options, so 62^7 is about 3.52 trillion. One more character multiplies that by 62.
**Example from our code:** [secure-random-generator.ts](../server/src/modules/short-code/secure-random-generator.ts)
**SQL or code snippet:** `Array.from({ length }, () => randomInt(62))`
**Trade-offs:** Shorter codes look nicer but collide more and are easier to guess.
**Follow-up questions:** Why not `Math.random()`? Why is `randomByte % 62` biased?

### LEVEL 2

#### Q: Two requests generate the same code at the same moment. What happens?

**Short answer:** "Both try to insert, and the primary key lets only one succeed. The other gets no row back, so it generates a new code."
**Detailed explanation:** If the first transaction has not committed, the second insert waits for it. If the first commits, the second does nothing. If the first rolls back, the second succeeds.
**Example from our code:** [insert-with-unique-code.ts](../server/src/modules/short-code/insert-with-unique-code.ts), tested with 50 concurrent creations.
**SQL or code snippet:** `INSERT ... ON CONFLICT DO NOTHING RETURNING ...`
**Trade-offs:** A collision costs one more round trip and a short wait.
**Follow-up questions:** Why not run a `SELECT` first? Why not retry when the connection is lost?

#### Q: Why does your retry use jitter, and is it really needed?

**Short answer:** "Jitter stops many clients from retrying at the same moment. For random collisions it matters little, so I keep the waits very short. It is mostly protection if something else is wrong."
**Detailed explanation:** Without jitter, requests that fail together retry together. A random wait spreads them out.
**Example from our code:** `backoffCapMs` in the same file.
**SQL or code snippet:** `wait = random(0, min(100, 5 * 2^(attempt - 1)))`
**Trade-offs:** Waiting adds latency, and it must not happen while holding a transaction open.
**Follow-up questions:** What do you do when all attempts fail? What would you monitor?

### LEVEL 3

#### Q: How does generation change at one trillion links?

**Short answer:** "At one trillion links on one domain, about 28% of seven-character attempts would collide. I would move new links to eight characters before that, which brings it down to about 0.5%."
**Detailed explanation:** The chance is the number of used codes divided by all codes. Old links keep working, because codes can have different lengths.
**Example from our code:** `new SecureRandomBase62Generator({ length: 8 })`
**SQL or code snippet:** `1e12 / 62^7 = 0.28`, `1e12 / 62^8 = 0.0046`
**Trade-offs:** Links get one character longer. Leased ranges would avoid it but add a counter and a secret key. This is a calculation, not something I have tested.
**Follow-up questions:** How does ID leasing work? Why is a unique constraint still needed with it?

## F5 Redirect: answers

### LEVEL 1

#### Q: Why `302` and not `301`?

**Short answer:** "Browsers can remember a 301 indefinitely. If the owner changes the link, those visitors never see it, and we can't count their clicks."
**Detailed explanation:** A `302` with `no-store` makes every visit come to our server. `307` does the same and also keeps the HTTP method.
**Example from our code:** [redirect.routes.ts](../server/src/modules/redirect/redirect.routes.ts)
**SQL or code snippet:** `res.status(redirectStatus).set("Location", destinationUrl).end()`
**Trade-offs:** We serve more requests than with `301`.
**Follow-up questions:** When would `301` be right? Can a `410` be cached by a browser?

### LEVEL 2

#### Q: What happens inside one redirect, and how many database reads does it need?

**Short answer:** "I turn the hostname into a domain and look up the domain and code. With a cache hit there are no database reads. With a miss there is one, by primary key. A custom domain can need one more, about once a minute per server."
**Detailed explanation:** Status and expiry are checked on every request, even for cached links, because time passes while a link is in the cache.
**Example from our code:** [redirect.service.ts](../server/src/modules/redirect/redirect.service.ts)
**SQL or code snippet:** `SELECT destination_url, redirect_status, status, expires_at, version FROM url_mappings WHERE domain_id = $1 AND short_code = $2`
**Trade-offs:** Clicks are not counted yet. That will happen asynchronously.
**Follow-up questions:** Why separate this path from the management API? Why 404 for a disabled link but 410 for a deleted one?

## F6 Link management: answers

### LEVEL 2

#### Q: Two people edit the same link at the same time. What happens?

**Short answer:** "Each link has a version. The update only works if the version is still the one the client read. The second person gets a 409 and has to reload."
**Detailed explanation:** This is optimistic locking. Nobody waits for a lock; we detect the conflict when writing.
**Example from our code:** `update` in [prisma-url-mapping-repository.ts](../packages/database/src/repositories/prisma-url-mapping-repository.ts)
**SQL or code snippet:** `UPDATE url_mappings SET ..., version = version + 1 WHERE domain_id = $1 AND short_code = $2 AND owner_id = $3 AND version = $4`
**Trade-offs:** If the client leaves out the version, only changes during the request itself are detected.
**Follow-up questions:** When is pessimistic locking better? Why is no explicit transaction needed?

#### Q: How do you validate a destination URL?

**Short answer:** "I parse it with the standard URL parser and allow only http and https. Checking the text itself is risky, because browsers ignore some characters, like a tab inside 'javascript'."
**Detailed explanation:** I also reject usernames in URLs, because `https://bank.com@evil.com` goes to evil.com, and links to Shortly itself, which could loop.
**Example from our code:** `destinationUrlSchema` in [url.schemas.ts](../server/src/modules/urls/url.schemas.ts)
**SQL or code snippet:** `["http:", "https:"].includes(new URL(value).protocol)`
**Trade-offs:** This does not detect phishing or malware sites. That needs a reputation service.
**Follow-up questions:** Is this server-side request forgery? (No: we never fetch the URL.)

## F2 Authentication: answers

### LEVEL 1

#### Q: What is inside a JWT, and is it encrypted?

**Short answer:** "It holds claims, such as the user ID and expiry time, plus a signature. It is signed, not encrypted, so anyone can read it but nobody can change it unnoticed."
**Detailed explanation:** Never put secrets in it. The server recalculates the signature with its key and compares.
**Example from our code:** `verifyAccessToken` in [access-token.ts](../server/src/modules/auth/access-token.ts)
**SQL or code snippet:** `jwt.verify(token, secret, { algorithms: ["HS256"], issuer, audience })`
**Trade-offs:** No database read, but the content can be out of date for up to 15 minutes, for example the plan.
**Follow-up questions:** Why do you name the algorithm? What is the audience for?

### LEVEL 2

#### Q: How does refresh-token rotation detect theft?

**Short answer:** "Every refresh token works once. If a thief and the owner both have it, whoever comes second shows a used token. Then I end the session for both."
**Detailed explanation:** The token contains the session ID and a secret. The database keeps only the hash of the current secret, so an old one is easy to recognize.
**Example from our code:** `refresh` in [auth.service.ts](../server/src/modules/auth/auth.service.ts)
**SQL or code snippet:** `UPDATE sessions SET token_hash = $new WHERE id = $id AND token_hash = $old AND revoked_at IS NULL`
**Trade-offs:** Two browser tabs can look like a thief. For 10 seconds after a rotation I answer 409, so the tab simply tries again.
**Follow-up questions:** What if the response gets lost? Why is the update one statement?

### LEVEL 3

#### Q: How would you rotate the signing key across many servers?

**Short answer:** "I would give each key an ID, put that ID in the token, and accept two keys for a while. First all servers learn the new key, then they sign with it, and after 15 minutes the old key can go."
**Detailed explanation:** This is a design answer. Shortly has one key today, and changing it only forces a refresh.
**Example from our code:** `JWT_SECRET` in [env.ts](../server/src/config/env.ts)
**SQL or code snippet:** `{ "alg": "HS256", "kid": "2027-01" }`
**Trade-offs:** More configuration, but no moment where valid users are rejected.
**Follow-up questions:** Why would asymmetric keys help here?

## F4 Idempotency: answers

### LEVEL 1

#### Q: What does idempotent mean?

**Short answer:** "Doing it twice has the same effect as doing it once. Deleting a link is idempotent. Creating one is not, so clients can send a key that lets me recognize a repeat."
**Detailed explanation:** The second request returns the first response, not an error.
**Example from our code:** `createOnce` in [url.service.ts](../server/src/modules/urls/url.service.ts)
**SQL or code snippet:** `Idempotency-Key: 6f1c…`
**Trade-offs:** The client must create the key and keep it for retries.
**Follow-up questions:** Which HTTP methods are idempotent by definition?

### LEVEL 2

#### Q: Two requests with the same key arrive together. What happens in PostgreSQL?

**Short answer:** "Both insert the key. The second one waits on the unique index until the first transaction ends. If the first committed, the second returns its saved response. If it rolled back, the second does the work."
**Detailed explanation:** The key, the link and the response are in one transaction, so there is never a key without a link.
**Example from our code:** `run` in [prisma-idempotency-store.ts](../packages/database/src/repositories/prisma-idempotency-store.ts)
**SQL or code snippet:** `INSERT INTO idempotency_keys ... ON CONFLICT (owner_id, key) DO UPDATE ... WHERE k.expires_at <= now()`
**Trade-offs:** Waiting requests hold a database connection. The pool limits how many.
**Follow-up questions:** What does Read Committed guarantee here? Why not use Redis?

## F8 Caching: answers

### LEVEL 1

#### Q: What is cache-aside?

**Short answer:** "The application checks the cache first. On a miss it reads the database and stores the result for next time."
**Detailed explanation:** The database stays the source of truth, so losing the cache loses no data.
**Example from our code:** `find` in [cached-url-lookup.ts](../server/src/modules/url-cache/cached-url-lookup.ts)
**SQL or code snippet:** `return cached.hit ? cached.url : this.load(key)`
**Trade-offs:** The first request is slower, and we must invalidate after changes.
**Follow-up questions:** How does it differ from write-through?

### LEVEL 2

#### Q: What is a cache stampede, and how did you handle it?

**Short answer:** "When a popular entry expires, many requests miss together and all hit the database. In my server they share one read. In a test, 100 concurrent requests caused one database read."
**Detailed explanation:** The first request stores its promise in a map, and the others wait for it. TTLs also vary by up to 10%, so entries don't all expire together.
**Example from our code:** `load` in the same file.
**SQL or code snippet:** `const running = this.inFlight.get(id); if (running) return running;`
**Trade-offs:** It works per process. With ten servers there can be ten reads, which is still fine.
**Follow-up questions:** Why not a Redis lock? What if the shared read fails?

#### Q: Do you delete the cache before or after the database update?

**Short answer:** "After the commit. If I cleared it first, another request could load the old row again before my update was saved."
**Detailed explanation:** Even afterwards, a slow reader could write the old value back, so I leave a versioned marker instead of deleting the key.
**Example from our code:** `applyChanges` in [url.service.ts](../server/src/modules/urls/url.service.ts)
**SQL or code snippet:** `if version and version > tonumber(ARGV[1]) then return 0 end`
**Trade-offs:** If the process crashes between commit and invalidation, the old value can live until its TTL ends.
**Follow-up questions:** How would an outbox fix that?

### LEVEL 3

#### Q: One link suddenly gets most of the traffic. What do you do?

**Short answer:** "Redis takes that load off PostgreSQL, but one key still lives on one Redis node. Next I would keep hot links in each server's memory for about a second, and after that serve them from the network edge."
**Detailed explanation:** Hashing spreads different keys. It cannot split one key.
**Example from our code:** Hot-link test in [hot-url.js](../load-tests/hot-url.js), results in [benchmark-results.md](benchmark-results.md). In my local test, Redis cut database queries for this traffic from 115 to 16 per 1,000 requests, but throughput did not clearly improve.
**SQL or code snippet:** `hot && Math.random() < 0.9 ? 0 : ...`
**Trade-offs:** Each extra cache layer makes updates take longer to reach everyone. The in-memory layer is a proposal, not built.
**Follow-up questions:** How would you detect a hot key?

#### Q: Did Redis actually make it faster?

**Short answer:** "On normal traffic with 50 or more users, yes. On my laptop, throughput rose 1.7 to 2.1 times and database queries fell by over 99%. For one very popular link it made no clear difference, because simultaneous requests already shared one database read."
**Detailed explanation:** The benefit depends on the hit ratio. In an older test with visits spread over 100,000 links, only 45% hit the cache and throughput rose 1.6 times. With 10 users my three runs disagreed, so I make no claim there.
**Example from our code:** [benchmark.ts](../server/scripts/benchmark.ts), [results](benchmark-results.md)
**SQL or code snippet:** `npm run build:server && npm run bench -- <path to k6>`
**Trade-offs:** k6, the API and both databases shared one laptop. The numbers compare two setups. They do not show production capacity.
**Follow-up questions:** What limits throughput now? How would the result change with a remote database?

#### Q: Throughput stays flat when you add users, but latency rises. Why?

**Short answer:** "The system is already at its limit, so extra requests wait in line. In my PostgreSQL-only test, going from 10 to 200 users did not raise throughput (1,822 and 1,595 requests per second), while median latency rose from about 5 to 129 milliseconds."
**Detailed explanation:** Little's Law says: requests in progress = throughput × latency. If throughput cannot grow, 20 times more users means about 20 times more latency.
**Example from our code:** The 10, 50 and 200 user scenarios in [benchmark.ts](../server/scripts/benchmark.ts)
**SQL or code snippet:** `200 users / 1,595 per second = about 125 ms`
**Trade-offs:** A larger connection pool helps only if connections are the limit. I have not proved which resource is.
**Follow-up questions:** How would you find the bottleneck? Why use an arrival-rate test?

## F9 Rate limiting: answers

### LEVEL 1

#### Q: How does a token bucket work?

**Short answer:** "Each caller has a bucket of tokens. A request takes one, and tokens come back at a steady rate. An empty bucket means 429."
**Detailed explanation:** It allows a short burst but limits the average.
**Example from our code:** `TAKE_TOKEN` in [rate-limiter.ts](../server/src/modules/rate-limit/rate-limiter.ts)
**SQL or code snippet:** `tokens = min(limit, tokens + elapsed * limit / window)`
**Trade-offs:** A little more state than a simple counter, but no double burst at the edge of a time window.
**Follow-up questions:** What does Retry-After tell the client?

### LEVEL 2

#### Q: Why must reading and updating the bucket be one step?

**Short answer:** "If two requests both read one remaining token, both would pass. A Lua script runs in Redis without interruption, so only one gets it."
**Detailed explanation:** I tested this with 50 parallel requests on a bucket of 10. Exactly 10 passed.
**Example from our code:** `RedisRateLimiter` in the same file
**SQL or code snippet:** `redis.eval(TAKE_TOKEN, 1, key, limit, window)`
**Trade-offs:** The script must stay short, because Redis runs nothing else meanwhile.
**Follow-up questions:** Which clock does the script use, and why?

## F10-F12 Analytics: answers

### LEVEL 1

#### Q: Why not increment a counter during the redirect?

**Short answer:** "Every visitor would wait for a database write, and all clicks on a popular link would wait for the same row lock. I send the click to a queue after the redirect instead."
**Detailed explanation:** A worker adds clicks in batches, so 500 clicks on one link become one update of its daily total.
**Example from our code:** [redirect.routes.ts](../server/src/modules/redirect/redirect.routes.ts)
**SQL or code snippet:** `res.status(302).set("Location", url).end(); clicks.publish(event);`
**Trade-offs:** Reports are a few seconds behind, and a click can be lost if Redis is down.
**Follow-up questions:** Which clicks can be lost?

### LEVEL 2

#### Q: How do you avoid counting a click twice?

**Short answer:** "Each click has an ID. I insert it and ignore duplicates, and in the same statement I add only the rows that were really inserted to the totals."
**Detailed explanation:** At-least-once delivery plus an idempotent consumer has the effect of exactly once.
**Example from our code:** `record` in [prisma-click-event-repository.ts](../packages/database/src/repositories/prisma-click-event-repository.ts)
**SQL or code snippet:** `WITH new_events AS (INSERT ... ON CONFLICT (id) DO NOTHING RETURNING ...) INSERT INTO url_analytics SELECT ... FROM new_events`
**Trade-offs:** I must keep event IDs at least as long as a repeat is possible.
**Follow-up questions:** What if the worker crashes before the commit? And after it?

#### Q: What is a dead-letter queue, and what belongs in it?

**Short answer:** "It holds messages that keep failing, so they don't block the others. A person can look at them and replay them later. A database outage is not the message's fault, so my worker waits instead."
**Detailed explanation:** Unreadable events go there at once. Others get five attempts with growing pauses.
**Example from our code:** `process` in [click-worker.ts](../server/src/modules/clicks/click-worker.ts)
**SQL or code snippet:** `if (!(await isDatabaseUp())) return false;`
**Trade-offs:** Someone must watch it. Shortly has no alert for it yet.
**Follow-up questions:** How do you replay safely?

### LEVEL 3

#### Q: When would you replace Redis Streams with Kafka?

**Short answer:** "When events no longer fit in memory during an outage, or when several teams need to read and replay the same events for days."
**Detailed explanation:** Redis keeps the stream in memory. Kafka keeps it on disk and spreads it over servers.
**Example from our code:** [analytics.md](analytics.md)
**SQL or code snippet:** `XADD clicks MAXLEN ~ 1000000 * event ...`
**Trade-offs:** Kafka is another system to run. For one worker and one consumer it would be too much.
**Follow-up questions:** How would you partition the topic? What happens with a hot link?

## F13 Partitioning: answers from Scale Lab

### LEVEL 2

#### Q: What breaks when hash % 4 becomes hash % 5?

**Short answer:** "Almost every record gets a new server. In my simulator it is 80 percent. With fixed buckets, I move only some buckets, about 20 percent of the data, and only to the new server."
**Detailed explanation:** A record stays only if both remainders are equal, which is one case in five here.
**Example from our code:** `rebalance` in [placement.ts](../packages/scale-lab/src/placement.ts)
**SQL or code snippet:** `bucket = hash % 256; shard = shardOf[bucket]; node = nodeOf[shard]`
**Trade-offs:** Buckets need a map that all servers agree on. This is a simulation, not a production system.
**Follow-up questions:** How would you move a bucket while writes continue?

## Answer template

```markdown
## FX Feature name

### LEVEL 1 / 2 / 3

#### Q: Question

**Short answer:**
**Detailed explanation:**
**Example from our code:** (file path and line)
**SQL or code snippet:**
**Trade-offs:**
**Follow-up questions:**
```
