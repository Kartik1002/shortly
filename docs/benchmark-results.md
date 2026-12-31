# Benchmark Results

The first load test compares redirects with and without Redis on one laptop. On normal traffic Redis roughly doubled throughput. For a single very popular link it did not help. Nothing has been measured on Neon.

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
| BENCH-001 | PostgreSQL-only redirect | What is the baseline? | F7 | Done locally |
| BENCH-002 | Redis + PostgreSQL redirect | How much does caching help? | F8 | Done locally |
| BENCH-003 | Normal traffic vs one hot key | What happens when a link goes viral? | F8 | Done locally |
| BENCH-004 | Increasing concurrency | Where does latency start rising sharply? | F7, F8 | Partly: 10, 50 and 200 users |
| BENCH-005 | Redis stopped during load | Does the service degrade safely? | F14 | Not run |
| BENCH-006 | Plain vs hash-partitioned table | Does partitioning help our queries? | F13 | Not run |

## Summary

Each metric is the median of three runs, all on 2026-12-31. Times are in milliseconds. No request failed.

| Traffic | VUs | Setup | RPS (lowest-highest) | p50 | p95 | p99 | Database reads per 1,000 requests | Redis hits |
|---|---|---|---|---|---|---|---|---|
| Normal | 10 | PostgreSQL only | 1,107 (1,033-1,147) | 7.53 | 15.01 | 17.24 | 969 | - |
| Normal | 10 | With Redis | 2,249 (2,146-2,383) | 3.45 | 8.49 | 11.80 | 32 | 97% |
| Normal | 50 | PostgreSQL only | 1,176 (1,174-1,267) | 38.50 | 66.57 | 74.63 | 905 | - |
| Normal | 50 | With Redis | 2,462 (2,274-2,477) | 18.06 | 35.70 | 43.66 | 22 | 98% |
| Normal | 200 | PostgreSQL only | 1,067 (1,055-1,129) | 183.50 | 278.14 | 349.86 | 817 | - |
| Normal | 200 | With Redis | 2,441 (2,199-2,508) | 74.46 | 122.23 | 158.64 | 20 | 98% |
| Wide | 50 | PostgreSQL only | 1,078 (1,054-1,105) | 41.97 | 71.45 | 86.47 | 973 | - |
| Wide | 50 | With Redis | 1,755 (1,742-1,794) | 26.62 | 53.62 | 65.33 | 547 | 45% |
| Hot link | 50 | PostgreSQL only | 2,412 (2,350-2,521) | 18.96 | 34.08 | 42.04 | 114 | - |
| Hot link | 50 | With Redis | 2,301 (2,228-2,352) | 19.07 | 38.06 | 47.63 | 37 | 96% |

- **Normal:** visits go to 5,000 links, and some are much more popular than others.
- **Wide:** the same pattern over all 100,000 links.
- **Hot link:** one link gets 90% of visits.

## BENCH-001 to BENCH-004: Redirects with and without Redis

**Date and commit:** 2026-12-31, uncommitted work on top of `783d1e6`
**Question:** How much does Redis help, and when does it not?

**Environment**
- Laptop: Intel i5-1135G7 (8 logical CPUs), 8 GB RAM, Windows 11
- k6 2.4.0, one API process, PostgreSQL and Redis all ran on this laptop
- PostgreSQL 18.7, Memurai (Redis-compatible 8.2.13), Node 22.16.0
- Connection pool: 10

**Setup**
- 100,000 links
- Constant virtual users (VUs), each sending its next request as soon as the last one finishes
- 10 s warm-up, then 15 s measured. The cache is emptied and the API restarted before each scenario.
- Command: `npm run build && npm run bench -- <path to k6>`
- Raw output, all 30 runs: [2026-12-31-redirect-benchmark.json](evidence/2026-12-31-redirect-benchmark.json)
- Not recorded: CPU, memory and database connection use

**Interpretation**
- **Normal traffic:** throughput was 2.0 to 2.3 times higher with Redis, and p95 was 43% to 56% lower. Database reads fell by about 97%.
- **Wide traffic:** the gain dropped to 1.6 times, because only 45% of requests hit the cache. The warm-up was too short to load most links.
- **Hot link:** no throughput gain. The PostgreSQL-only median was slightly higher, although the ranges overlap by only 2 RPS. The API already lets simultaneous requests for one link share a database read, so PostgreSQL was doing little work before Redis was added.
- **More users:** from 10 to 200 users, throughput stayed flat in both setups while latency rose. Extra requests only waited in line, so both were already at their limit with 10 users.

**Bottleneck identified:** None proven. With Redis, throughput stops near 2,400 RPS while PostgreSQL does little work. This suggests that the single Node process or the shared CPU is the limit, but CPU use was not recorded.

**What this does not show**
- Production capacity. Four programs competed for one CPU.
- Results on Neon, where each database read also crosses a network. Redis could help more or less there.
- PostgreSQL without request sharing. It was active in both setups.
- How many users the service can handle below 10, or at a fixed arrival rate.

**Possible next steps:** Record CPU use, run k6 on another machine, use a fixed arrival rate, and try several API processes.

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
