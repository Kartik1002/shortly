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
**Solution implemented:** Set `DIRECT_URL` when running `migrate diff`. A placeholder works for `--from-empty`. (The variable was later renamed to `DATABASE_URL_UNPOOLED`, the name Neon uses.)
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

---

### Problem ID: PROB-003

**Date:** 2026-12-31
**Origin:** Found by a test
**Feature/module:** Neon Functions adapter
**Problem encountered:** All 93 tests passed, but Jest never exited.
**Expected behavior:** The process ends after the last test.
**Actual behavior:** `Jest did not exit one second after the test run has completed`, until a 90-second limit stopped it, in three runs out of three.
**Root cause:** The adapter starts a private HTTP server that nothing closes. An open server keeps a Node process alive.
**Debugging process:** The database and Redis processes had already stopped, so teardown had finished. Running each test file alone showed that only `fetch-adapter` hung. `--detectOpenHandles` pointed to the line that starts the server.
**Solutions considered:** Force Jest to exit (hides the cause); add a close function (nothing would call it in production); let the process exit despite the server.
**Solution implemented:** `unref()` on the server, and on its idle connections, which still delayed the exit after the first fix.
**Code changes:** [fetch-adapter.ts](../app/server/src/shared/fetch-adapter.ts)
**Verification:** The full suite passes 93 of 93 and exits by itself without the warning.
**Lessons learned:** Passing tests do not prove a clean shutdown. In production, the same mistake can delay a deployment.
**Interview question:** Tell me about a resource leak you found.
**Interview answer using STAR:**
- Situation: My tests passed, but the test process never ended.
- Task: I had to find what kept it alive.
- Action: I ran each test file alone, found the one that hung, and used Jest's open-handle detection. It was a small internal server that was never released.
- Result: I marked it as not keeping the process alive, and the suite now exits normally.
**Possible follow-up questions:** What does `unref` do? What is a graceful shutdown?

---

### Problem ID: PROB-004

**Date:** 2026-12-31
**Origin:** Found during development
**Feature/module:** F8, benchmark script
**Problem encountered:** The first benchmark reported a Redis hit ratio that was too low.
**Expected behavior:** The hit ratio shows the share of redirects answered from Redis.
**Actual behavior:** The ratio did not match the small number of database reads in the same run.
**Root cause:** The script used Redis's server-wide counters: hits / (hits + misses). Our Lua write script also runs `GET` before storing a value, so each miss was counted twice.
**Debugging process:** We compared the ratio with PostgreSQL's own read counter. They could not both be right, so we looked for other commands that change the Redis counters.
**Solutions considered:** Count hits in the application (adds code only for the benchmark); divide hits by the number of requests k6 sent.
**Solution implemented:** Hits divided by requests. We deleted the first results file and ran everything again.
**Code changes:** `redisHits` in [benchmark-redirect.ts](../app/server/scripts/benchmark-redirect.ts)
**Verification:** In the new results, a 97% to 98% hit ratio matches 20 to 32 database reads per 1,000 requests.
**Lessons learned:** Know exactly what a counter counts, and check it against a second source.
**Interview question:** Tell me about a time your measurements were wrong.
**Interview answer using STAR:**
- Situation: I was measuring how much Redis helped my redirects.
- Task: I needed numbers I could trust.
- Action: The hit ratio didn't fit the number of database reads. I found that my own Lua script also reads the key, so Redis counted each miss twice. I changed the formula and repeated the whole benchmark.
- Result: The hit ratio and the database reads now agree, and I published only the corrected results.
**Possible follow-up questions:** Why does the script read before it writes? What other metrics would you check?

---

### Problem ID: PROB-005

**Date:** 2026-12-31
**Origin:** Found during development
**Feature/module:** Temporary PostgreSQL for tests and benchmarks
**Problem encountered:** The benchmark finished and saved its results, but the command never ended.
**Expected behavior:** The process exits after stopping its servers.
**Actual behavior:** It kept waiting, with one PostgreSQL process still running.
**Root cause:** On Windows, the `embedded-postgres` library force-kills PostgreSQL's process tree. One PostgreSQL 18 I/O worker survived and kept the output pipe open, so Node kept waiting.
**Debugging process:** We listed the remaining processes and found a PostgreSQL worker whose parent was gone. Stopping that one process released the command immediately.
**Solutions considered:** Force our script to exit (leaves the orphan running); ask PostgreSQL to shut down properly.
**Solution implemented:** On Windows, run `pg_ctl stop -m fast -w`, which waits until PostgreSQL has stopped.
**Code changes:** `stopCleanlyOnWindows` in [temporary-postgres.ts](../packages/database/test/temporary-postgres.ts)
**Verification:** The full benchmark exited with code 0. The test suite passed three times in a row, and no PostgreSQL processes were left.
**Lessons learned:** Ask a database to stop before killing it. The fix also clears a private field of the library, so check it after upgrades.
**Interview question:** Tell me about a process that would not exit.
**Interview answer using STAR:**
- Situation: My benchmark finished but the command hung.
- Task: I had to find what it was waiting for.
- Action: I looked at the remaining processes and found a PostgreSQL worker that had survived a forced kill. Stopping it ended the hang, which confirmed the cause. I replaced the kill with a normal shutdown.
- Result: The command now exits by itself and leaves nothing behind.
**Possible follow-up questions:** What is an orphan process? Why can an open pipe keep a process alive?

## Part 2: Potential failure scenarios

Mitigations are **proposed** unless the last column says **Tested**. A tested scenario was prevented by design. It never happened as a bug.

| ID | Feature | What could go wrong | Proposed mitigation | Planned proof |
|---|---|---|---|---|
| PFS-001 | F3 Creation | Two requests check a code, both see it free, both insert | Insert directly and rely on the unique constraint | **Tested:** 50 concurrent inserts of one code |
| PFS-002 | F3 Creation | A unique violation aborts the transaction, so every retry inside it fails | `ON CONFLICT DO NOTHING` | **Tested:** insert succeeds after a collision in the same transaction |
| PFS-003 | F4 Idempotency | A client retries after a timeout and creates two links | Store the key and the URL in one transaction | Send the same key in parallel; expect one row |
| PFS-004 | F4 Idempotency | The same key is reused with a different body | Store a request hash and return `422` on mismatch | Integration test |
| PFS-005 | F6 Pagination | PostgreSQL stores microseconds but JavaScript `Date` keeps milliseconds, so a cursor skips or repeats rows | Use `TIMESTAMPTZ(3)` with `domain_id, short_code` as tie-breakers | **Tested:** 25 links with one timestamp |
| PFS-006 | F8 Cache | A reader loads an old row, a writer updates and clears the cache, then the reader stores the old value | Versioned marker and a Lua script | **Tested** with a controlled interleaving |
| PFS-007 | F8 Cache | A popular key expires and many requests hit PostgreSQL together | Coalescing per process, TTL jitter | **Tested:** 100 concurrent misses, one read |
| PFS-008 | F8 Cache | "Not found" is cached, then someone creates that alias | Clear the negative entry after creation; keep its TTL short | **Tested:** request, create, request again |
| PFS-009 | F8 Cache | Redis is slow rather than down, so every redirect waits | Short command timeout, then fall back to PostgreSQL | **Tested** with a paused Redis |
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
