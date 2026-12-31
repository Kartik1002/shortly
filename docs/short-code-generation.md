# Short-Code Generation

Code: [app/server/src/modules/short-code](../app/server/src/modules/short-code)

The module knows nothing about URLs, Express or Prisma. It has two separate parts:

1. **A `ShortCodeGenerator`** proposes a code.
2. **`insertWithUniqueCode`** passes it to an insert function and retries if the code is taken.

```ts
const url = await insertWithUniqueCode(generator, (shortCode) =>
  urls.insertIfAbsent({ domainId, shortCode, ownerId, destinationUrl }),
);
```

**The rule behind the design:** a generator only suggests. The primary key `(domain_id, short_code)` decides. There is no "does this code exist?" query, because another request could take the code right after the check.

## Status

| Part | Status |
|---|---|
| Secure random strategy and retry | Implemented and tested with PostgreSQL |
| Leased-range strategy | Working prototype, tested, not recommended for use yet |
| URL creation API | Not built. Concurrency was tested at the repository level, not over HTTP |

## Collision handling

| Event | Behavior |
|---|---|
| Code is free | Row is returned |
| Code is taken | `ON CONFLICT DO NOTHING` returns no row; wait, then try a new code |
| All attempts collide | `ShortCodeExhaustedError`. Defaults to 5 attempts |
| Generator fails | `ShortCodeGenerationError`, no insert attempted |
| Database error | Passed on, not retried, because the row may already have been saved |

The wait before each retry is a random number of milliseconds from 0 to `min(100, 5 × 2^(attempt - 1))`.

Backoff matters less here than usual. It helps when many clients fight over a busy resource, but a random collision is just bad luck, and a new code would normally work immediately. We keep the delays small. They mainly protect the database if something is broken, such as a generator that keeps returning the same code.

Do not call this function inside an open transaction: the waits would hold a database connection. When idempotency is added (F4), each attempt should be its own transaction.

## Strategy 1: SecureRandomBase62Generator

Picks 7 characters with Node's `crypto.randomInt`, which draws from a secure source without bias.

**Why not `randomByte % 62`?** A byte has 256 values, and 256 = 4 × 62 + 8. The first 8 characters would each appear 5 times out of 256 and the others 4 times.

## Strategy 2: LeasedRangeIdGenerator (prototype)

```text
Database counter --lease 1,000 IDs--> server memory --> FF1 --> base62 --> code
```

1. One SQL statement moves the counter forward and returns the start of the block. Its row lock makes concurrent servers wait their turn, so blocks never overlap.
2. The server uses the block from memory. Requests that find it empty share a single new lease.
3. FF1 scrambles each ID so that codes do not reveal their order.

| Requirement | How it is met |
|---|---|
| Transactional reservation | A single atomic `INSERT ... ON CONFLICT DO UPDATE` |
| No range reused | The counter only increases, and the store does not accept a transaction client. If a surrounding transaction rolled back, the block could be issued twice |
| Crashes tolerated | Unused IDs are skipped. A block of 1,000 is a tiny part of 3.52 trillion |

### Why FF1

We need a keyed, reversible, one-to-one mapping from 7 base62 digits to 7 base62 digits. That is called format-preserving encryption. FF1 is specified in [NIST SP 800-38G](https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-38G.pdf), so we did not invent a cipher. The implementation comes from `@noble/ciphers`, and a test checks it against a NIST sample.

### Limitations

- The library's independent audit covered version 1.0.0. We use 1.3.0, and JavaScript cannot guarantee constant-time execution.
- FF1 hides order. It does not make links private.
- Changing the key or code length changes the mapping, so new codes can collide with old ones.
- Restoring an old database backup can move the counter back and reissue ranges.
- Custom aliases share the same namespace and can take a code before the generator reaches it.
- No key storage or rotation process exists.

In all collision cases above, the primary key still prevents duplicates. **The retry loop is therefore needed with both strategies.**

## Comparison

| | Secure random | Leased range |
|---|---|---|
| Collisions between generated codes | Rare, grow as the space fills | None while key, length and counter history stay intact |
| Database work to generate | None | One write per block |
| Works if the database is briefly down | Yes, but the insert would fail anyway | Until the block runs out |
| Shared state | None | Counter and secret key |
| Main operational risk | Code space filling up | Key handling and counter recovery |

**We use secure random.** At 1 billion links on one domain, a calculated 0.03% of inserts would need a retry. That does not justify a counter and a secret key.

**We would reconsider** if measured collision rates became significant and longer codes were unacceptable. Adding an eighth character is the simpler first step.
