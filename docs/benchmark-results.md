# Benchmark Results

**No load tests have been run.** There is no API to test yet. The only measurements so far are single-query database plans and index write costs.

## Rules

1. Record results as produced, including disappointing ones.
2. Change one variable at a time.
3. Run each scenario at least 3 times. Report the median run and the spread.
4. Warm up first, and exclude the warm-up from the results.
5. Do not follow redirects, or the test measures the destination website.
6. State where k6 ran. On one laptop, k6, the API and the database compete for the same CPU, so results are useful for comparison but are not production capacity.
7. Save raw k6 summaries in the repository and link them.

## Planned comparisons

| ID | Scenario | Question | Feature | Status |
|---|---|---|---|---|
| BENCH-001 | PostgreSQL-only redirect | What is the baseline? | F7 | Not run |
| BENCH-002 | Redis + PostgreSQL redirect | How much does caching help? | F8 | Not run |
| BENCH-003 | Normal traffic vs one hot key | What happens when a link goes viral? | F8 | Not run |
| BENCH-004 | Increasing concurrency | Where does latency start rising sharply? | F7, F8 | Not run |
| BENCH-005 | Redis stopped during load | Does the service degrade safely? | F14 | Not run |
| BENCH-006 | Plain vs hash-partitioned table | Does partitioning help our queries? | F13 | Not run |

## Summary

| ID | Date | Dataset | VUs | RPS | p50 | p95 | p99 | Errors | Cache hit ratio |
|---|---|---|---|---|---|---|---|---|---|
| None yet | | | | | | | | | |

## Query plans

Captured on 2026-12-31 with `npm run db:explain`. Raw output: [2026-12-31-query-plans.txt](evidence/2026-12-31-query-plans.txt).

**Environment:** laptop, Intel i5-1135G7, 8 GB RAM, Windows 11, embedded PostgreSQL 17.12, 500,000 links, warm cache, one connection. Not measured on Neon.

| Query | With index | Without index |
|---|---|---|
| Links by owner, first page | 25 buffers, 0.051 ms | 8,727 buffers, 53.402 ms |
| 100 overdue links | 102 buffers, 0.087 ms | 8,695 buffers, 58.028 ms |

| Page after 400 links | Buffers | Time |
|---|---|---|
| Cursor | 26 | 0.063 ms |
| `OFFSET` | 494 | 1.204 ms |

**Interpretation:** The indexes replace a scan of the whole table with a small read. Buffer counts are the stronger evidence, since each time is a single measurement.

**Cost:** The two secondary indexes add 93 bytes of WAL per inserted link (32%). See [database-design.md](database-design.md#write-overhead-of-each-index).

## Reading the metrics

- **p95 = 40 ms** means 95% of requests finished within 40 ms and 5% took longer.
- **Averages hide slow requests**, so always look at p95 and p99.
- **RPS depends on the test type.** With a fixed number of virtual users, a slow server receives fewer requests, which can hide the problem. An arrival-rate test keeps sending traffic at a set rate.

## Entry template

```markdown
### BENCH-XXX: Title

**Date and commit:**
**Question:**

**Environment**
- Hardware/hosting:
- Where k6 ran:
- PostgreSQL / Redis / Node versions:
- Connection pool size:

**Setup**
- Dataset size:
- Key distribution:
- Virtual users or arrival rate:
- Duration (warm-up / measured):
- Test command:
- Raw output:

| Metric | Run 1 | Run 2 | Run 3 |
|---|---|---|---|
| RPS | | | |
| p50 | | | |
| p95 | | | |
| p99 | | | |
| Error rate | | | |
| Database queries | | | |
| Cache hit ratio | | | |
| CPU / memory | | | |
| Database connections | | | |

**Interpretation:**
**Bottleneck identified:** (include the evidence)
**Possible optimization:**
```
