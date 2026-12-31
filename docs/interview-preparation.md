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
| F2 Authentication | Listed | After implementation |
| F3 Short codes | Listed | Started, 4 answers below |
| F4 Idempotency | Listed | After implementation |
| F5 Redirect | Listed | After implementation |
| F6 Link management | Listed | After implementation |
| F8 Caching | Listed | After implementation |
| F9 Rate limiting | Listed | After implementation |
| F10-F12 Analytics and outbox | Listed | After implementation |
| F13 Partitioning | Listed | After implementation |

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
**Example from our code:** [secure-random-generator.ts](../app/server/src/modules/short-code/secure-random-generator.ts)
**SQL or code snippet:** `Array.from({ length }, () => randomInt(62))`
**Trade-offs:** Shorter codes look nicer but collide more and are easier to guess.
**Follow-up questions:** Why not `Math.random()`? Why is `randomByte % 62` biased?

### LEVEL 2

#### Q: Two requests generate the same code at the same moment. What happens?

**Short answer:** "Both try to insert, and the primary key lets only one succeed. The other gets no row back, so it generates a new code."
**Detailed explanation:** If the first transaction has not committed, the second insert waits for it. If the first commits, the second does nothing. If the first rolls back, the second succeeds.
**Example from our code:** [insert-with-unique-code.ts](../app/server/src/modules/short-code/insert-with-unique-code.ts), tested with 50 concurrent creations.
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
