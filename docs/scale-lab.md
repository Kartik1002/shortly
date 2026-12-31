# Scale Lab

An educational simulator at `/scale-lab`. **It is not a distributed database**, and none of its numbers are measurements of Shortly.

Code: [packages/scale-lab](../packages/scale-lab). Tests: [scale-lab.test.ts](../packages/scale-lab/test/scale-lab.test.ts). It runs in the browser and has no dependencies. The server does not import it, so it cannot affect real links.

## The model

```text
short code --hash--> bucket (never changes) --> logical shard --> physical node
                     256                        16                4
```

| Term | Meaning |
|---|---|
| Bucket | Small fixed group of links: `hash % 256` |
| Logical shard | A set of buckets. A label, not a machine. |
| Physical node | A database server that holds several shards |

A link's bucket never changes. Growing only changes the two small maps, so no link has to be hashed again.

## What it shows

| Topic | Result with the default settings |
|---|---|
| Adding a fifth node with `hash % nodes` | 80% of records move |
| The same with consistent hashing | about 20% |
| The same with buckets and shards | about 19%, only to the new node |
| Adding a 17th shard | about 6% of records, in whole buckets |
| 30% of traffic to one link | its shard gets about 8 times the traffic of the others |
| A failed node with 2 copies | nothing is lost, but the next node serves both sets of shards |
| A failed node with 1 copy | its share of the links is unavailable |

**Why does the hot link not get better with more shards?** One link belongs to exactly one shard. Caching helps, because it answers repeated reads before they reach the shard.

### Replication and failover

| Choice | Advantage | Price |
|---|---|---|
| Asynchronous copies | Fast writes | The last writes can be lost |
| Synchronous copies | Confirmed writes survive | Every write waits for a second server |
| Automatic failover | Short outage | A wrong decision can create two primaries |
| Manual failover | A person checks first | Longer outage |

## What is calculated, and how

- **Really calculated:** hashes of 1,000 to 200,000 made-up codes, their bucket, shard and node, and which of them move.
- **Estimated from your settings:** requests per shard and node, cache hits and misses, load after a failure.
- The hash is 32-bit FNV-1a with MurmurHash3's finalizer. The dataset comes from a fixed seed, so the same settings always give the same result.

## Limitations

- No database, network, disk or real traffic is involved. It says nothing about latency or throughput.
- The cache hit ratio is an input. Real ratios depend on traffic; ours are in [benchmark-results.md](benchmark-results.md).
- Apart from the hot link, all links get equal traffic. In reality popularity is very uneven.
- Moving shards and failing over happen instantly. In reality data must be copied while writes continue.
- All nodes are equally strong, and only one can fail.
- Copies always live on the following nodes. Real systems also consider racks and regions.
- Results for 200,000 records do not prove anything about billions.
