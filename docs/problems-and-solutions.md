# Problems and Solutions Log

This file has two separate parts:

- **Part 1: Actual problems.** Things that really happened, with evidence. These can be told as experience in an interview.
- **Part 2: Potential failure scenarios.** Risks we have thought about but not hit. In an interview, say "a risk I designed for", never "a bug I fixed".

A scenario moves to Part 1 only if it really occurs or is reproduced in a test. If it was reproduced on purpose, the entry says so.

## Part 1: Actual problems

### Problem ID: PROB-001

**Date:** 2026-12-31
**Origin:** Found during development
**Feature/module:** F1, migration tooling
**Problem encountered:** Generating the initial migration produced nothing, and no error was shown.
**Expected behavior:** `prisma migrate diff --from-empty --to-schema ... --script` prints the SQL for the schema.
**Actual behavior:** Empty output and exit code 0.
**Root cause:** `DIRECT_URL` was not set, so [prisma.config.ts](../packages/database/prisma.config.ts) contained no database URL. Prisma 7.10.1 then returned an empty result instead of an error. We confirmed the trigger but did not investigate Prisma's internals.
**Debugging process:** The schema passed validation and the exit code was 0, so we changed one input at a time. With a placeholder `DIRECT_URL`, the same command printed the full SQL.
**Solutions considered:** Always require `DIRECT_URL` (would break `prisma generate`, which needs no database); set it only where needed.
**Solution implemented:** Set `DIRECT_URL` when running `migrate diff`. A placeholder works for `--from-empty`.
**Code changes:** [temporary-postgres.ts](../packages/database/test/temporary-postgres.ts) always passes a URL to Prisma. [database.test.ts](../packages/database/test/database.test.ts) compares the migrated database with the schema.
**Verification:** The comparison test passes. After we changed an index by hand, the same command reported the difference. `migrate deploy` without a URL fails with a clear error, so deployments are not affected.
**Lessons learned:** Exit code 0 does not prove that a tool did its job. Check the output.
**Interview question:** Tell me about a tool that failed silently.
**Interview answer using STAR:**
- Situation: I was creating the first database migration.
- Task: I needed SQL generated from my Prisma schema.
- Action: The command succeeded but printed nothing. I changed one input at a time and found that the missing database URL caused it. I also added a test that compares the real database with the schema.
- Result: The migration was generated correctly, and schema drift now fails a test.
**Possible follow-up questions:** What is schema drift? Why do migrations use a different connection string?

---

### Problem ID: PROB-002

**Date:** 2026-12-31
**Origin:** Found during development
**Feature/module:** Test setup
**Problem encountered:** After a small TypeScript setting change, 14 of 31 passing tests failed.
**Expected behavior:** Setting `isolatedModules: true`, as a ts-jest warning suggested, should not change behavior.
**Actual behavior:** Every database query failed with `A dynamic import callback was invoked without --experimental-vm-modules`.
**Root cause:** Prisma's generated client loads its query compiler with `import()`. Previously ts-jest compiled this to CommonJS. With the new setting it kept the native `import()`, which Jest's sandbox does not support by default.
**Debugging process:** Only tests that used the database failed, and the setting was the only relevant change. The error pointed to a dynamic import, which we traced to Prisma's client.
**Solutions considered:** Undo the setting (keeps relying on hidden behavior); enable Node's experimental flag; give Jest its own CommonJS settings.
**Solution implemented:** Separate Jest settings that compile to CommonJS.
**Code changes:** [tsconfig.jest.json](../tsconfig.jest.json), [jest.config.js](../jest.config.js)
**Verification:** 31 of 31 tests passed in four runs in a row.
**Lessons learned:** The first setup worked by accident. Rerun tests after configuration changes too.
**Interview question:** Describe a time when a small configuration change broke something.
**Interview answer using STAR:**
- Situation: I followed a tool's warning and changed one TypeScript setting.
- Task: 14 tests broke, and I had to find out why.
- Action: I noticed that only database tests failed and traced the error to a dynamic import in Prisma's client. I gave the test runner explicit module settings.
- Result: All 31 tests passed again, and the setup no longer depended on hidden behavior.
**Possible follow-up questions:** How do CommonJS and ES modules differ? Why not just undo the change?

## Part 2: Potential failure scenarios

Mitigations are **proposed** unless the last column says **Tested**. A tested scenario was prevented by design. It never happened as a bug.

| ID | Feature | What could go wrong | Proposed mitigation | Planned proof |
|---|---|---|---|---|
| PFS-001 | F3 Creation | Two requests check a code, both see it free, both insert | Insert directly and rely on the unique constraint | **Tested:** 50 concurrent inserts of one code |
| PFS-002 | F3 Creation | A unique violation aborts the transaction, so every retry inside it fails | `ON CONFLICT DO NOTHING` | **Tested:** insert succeeds after a collision in the same transaction |
| PFS-003 | F4 Idempotency | A client retries after a timeout and creates two links | Store the key and the URL in one transaction | Send the same key in parallel; expect one row |
| PFS-004 | F4 Idempotency | The same key is reused with a different body | Store a request hash and return `422` on mismatch | Integration test |
| PFS-005 | F6 Pagination | PostgreSQL stores microseconds but JavaScript `Date` keeps milliseconds, so a cursor skips or repeats rows | Use `TIMESTAMPTZ(3)` with `domain_id, short_code` as tie-breakers | **Tested:** 25 links with one timestamp |
| PFS-006 | F8 Cache | A reader loads an old row, a writer updates and clears the cache, then the reader stores the old value | Short TTL first; versioned writes if the risk is unacceptable | Test with a controlled interleaving |
| PFS-007 | F8 Cache | A popular key expires and many requests hit PostgreSQL together | Single-flight per process, TTL jitter | Count database queries during a burst |
| PFS-008 | F8 Cache | "Not found" is cached, then someone creates that alias | Clear the negative entry after creation; keep its TTL short | Request, create, request again |
| PFS-009 | F8 Cache | Redis is slow rather than down, so every redirect waits | Short command timeout, then fall back to PostgreSQL | Inject latency |
| PFS-010 | F8 Cache | Redis dies and all traffic hits PostgreSQL at once | Bounded connection pool, fast failure, load shedding | Stop Redis during a load test |
| PFS-011 | F10 Analytics | A worker crashes after writing but before acknowledging, so clicks are processed twice | Deduplicate by event ID; aggregate only newly inserted events in the same transaction | Kill the worker between commit and acknowledgement |
| PFS-012 | F10 Analytics | Redis evicts the click stream to make space for cache entries | Eviction policy that only affects keys with a TTL, or a separate Redis | Fill memory in a test |
| PFS-013 | F10 Analytics | Two workers update the same daily rows in different orders and deadlock | Sort rows by key before the upsert | Run workers on overlapping batches |
| PFS-014 | F11 Outbox | The process crashes after the database commit but before clearing the cache | Write an outbox event in the same transaction | Crash between the two steps |
| PFS-015 | F16 Deployment | Each server instance opens its own pool and exhausts database connections | Pooled Neon endpoint and a limited pool per instance | Track connections during a load test |
| PFS-016 | F3 Creation | An ID lease runs inside a transaction that rolls back, so the block is issued twice | The store accepts only the root client; the primary key is the final guard | Enforced by types only |
| PFS-017 | F1 Schema | Two people edit the same link and one change is lost | Update only if `version` is unchanged | **Tested:** two concurrent edits, one succeeds |

## Entry template

```markdown
### Problem ID: PROB-XXX

**Date:**
**Origin:** Found during development | Found by a test | Reproduced deliberately from PFS-XXX
**Feature/module:**
**Problem encountered:**
**Expected behavior:**
**Actual behavior:** (include the real error output)
**Root cause:**
**Debugging process:**
**Solutions considered:**
**Solution implemented:**
**Code changes:**
**Verification:** (test name, output or benchmark ID)
**Lessons learned:**
**Interview question:**
**Interview answer using STAR:**
- Situation:
- Task:
- Action:
- Result:
**Possible follow-up questions:**
```
