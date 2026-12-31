# Benchmark Results

On one laptop, Redis made normal redirect traffic 1.7 to 2.1 times faster with 50 or more simultaneous users, and removed over 99% of database queries. It did not raise throughput for a single very popular link or for creating links. Nothing has been measured on Neon.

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
| BENCH-007 | Mostly reads, a few writes | Does the cache help mixed traffic? | F8 | Done locally |
| BENCH-008 | Creating links | How fast are writes? | F3 | Done locally |
| BENCH-009 | Click worker | How fast are waiting clicks stored? | F10 | One measurement |

## Current results: five load tests

Each metric is the median of three runs on 2026-12-31. Times are in milliseconds. No request failed.

| Test | VUs | Setup | RPS (lowest-highest) | p50 | p95 | p99 | Database queries per 1,000 requests | Redis hits |
|---|---|---|---|---|---|---|---|---|
| Redirects | 10 | PostgreSQL only | 1,822 (806-1,847) | 4.94 | 8.48 | 13.39 | 983 | - |
| Redirects | 10 | With Redis | 1,575 (1,366-2,923) | 5.05 | 11.85 | 16.23 | 44 | 94-99% |
| Redirects | 50 | PostgreSQL only | 1,551 (962-1,807) | 30.81 | 49.89 | 64.37 | 938 | - |
| Redirects | 50 | With Redis | 3,160 (1,824-3,173) | 14.87 | 20.60 | 27.90 | 4 | 96-99% |
| Concurrent | 200 | PostgreSQL only | 1,595 (928-1,826) | 128.86 | 163.70 | 185.14 | 846 | - |
| Concurrent | 200 | With Redis | 2,851 (1,784-3,085) | 66.57 | 98.97 | 122.94 | 4 | 96-99% |
| Hot link | 50 | PostgreSQL only | 3,158 (1,811-3,250) | 14.64 | 23.38 | 28.45 | 115 | - |
| Hot link | 50 | With Redis | 2,973 (2,290-3,039) | 15.82 | 22.72 | 30.39 | 16 | 96-97% |
| Read-heavy | 50 | PostgreSQL only | 1,623 (605-1,639) | 29.93 | 45.54 | 54.24 | 931 | - |
| Read-heavy | 50 | With Redis | 2,424 (2,355-2,470) | 19.19 | 33.13 | 44.29 | 40 | 98-99% |
| Create links | 20 | PostgreSQL only | 622 (534-658) | 30.50 | 41.94 | 56.59 | 1,000 | - |
| Create links | 20 | With Redis | 615 (599-644) | 31.59 | 39.19 | 48.77 | 1,000 | - |

- **Redirects and Concurrent:** visits go to 5,000 links, and some are much more popular than others.
- **Hot link:** one link gets 90% of visits.
- **Read-heavy:** 95% redirects, 4% link details, 1% new links.
- **Create links:** every request creates a link.

**The runs were uneven.** Run 1 was slower than runs 2 and 3 in most scenarios, and we do not know why. The two setups were measured one after the other in each run, so this table compares them within the same run:

| Test | Redis throughput compared with PostgreSQL only: run 1 / 2 / 3 | Conclusion |
|---|---|---|
| Redirects, 10 VUs | 1.95 / 0.75 / 1.58 | Inconclusive. In run 2, other programs used 33% of the CPU just before the Redis test |
| Redirects, 50 VUs | 1.90 / 2.05 / 1.75 | Faster with Redis |
| Concurrent, 200 VUs | 1.92 / 1.79 / 1.69 | Faster with Redis |
| Hot link, 50 VUs | 1.26 / 0.94 / 0.94 | No clear gain |
| Read-heavy, 50 VUs | 3.89 / 1.49 / 1.51 | Faster with Redis. Run 1 is an outlier |
| Create links, 20 VUs | 1.15 / 0.98 / 0.96 | No clear difference, as expected: the cache is not used for writes |

**What we can say**
- With 50 or 200 users on normal traffic, Redis raised throughput 1.7 to 2.1 times and removed over 99% of database queries.
- For one hot link, Redis did not raise throughput. The API already lets simultaneous requests for one link share a database read.
- The drop in database queries is the most reliable result. It appeared in every redirect run, including the noisy ones.

### Click worker

The worker stored 100,000 waiting click events in 5.22 s, about 19,200 per second. This is a single measurement. In the noisy earlier attempt the same test took 17.16 s (about 5,800 per second), so treat it as a rough range.

### Setup

- **Laptop:** Intel i5-1135G7 (8 logical CPUs), 8 GB RAM, Windows 11. k6, one API process, PostgreSQL and Redis shared it. About 1 GB of memory was free before the test.
- **Versions:** k6 2.4.0, PostgreSQL 18.7, Memurai (Redis-compatible 8.2.13), Node 22.16.0
- **Data:** 100,000 links, connection pool of 10
- **Timing:** 10 s warm-up, then 15 s measured. The order of the two setups alternated between runs.
- **"PostgreSQL only"** means the link cache was off. Redis still received click events and counted rate limits, and request sharing was active in both setups.
- **The click worker was off** during the load tests.
- **Create links** adds rows, so the table grew during the test.
- **Code:** uncommitted work on top of `c94d16a`
- **Command:** `npm run build:server && npm run bench -- <path to k6>`
- **Raw output:** [2026-12-31-load-tests.json](evidence/2026-12-31-load-tests.json)

### An earlier attempt was repeated

The first attempt varied too much to use. For example, redirects with 10 users and no cache ranged from 687 to 1,807 RPS. We added a CPU measurement before each scenario and ran everything again. The first attempt is kept in [2026-12-31-load-tests-disturbed.json](evidence/2026-12-31-load-tests-disturbed.json). It points the same way at 50 and 200 users: faster with Redis.

### What these results do not show

- Production capacity, because all programs competed for one CPU.
- Results on Neon, where each database query also crosses a network.
- The cause of the throughput limit. CPU use during the tests was not recorded.

## Older results: redirects before click events

These tests ran earlier on the same day, before redirects published click events. Do not compare them directly with the table above.

Each metric is the median of three runs. Times are in milliseconds. No request failed.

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

### Details of the older test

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
