import {
  assignEvenly, countByOwner, DEFAULT_CONFIG, fnv1a, hash32, HashRing, movedShare, normalize, rebalance,
  type ScaleLabConfig, simulate, syntheticCodes,
} from "../src";

const run = (changes: Partial<ScaleLabConfig> = {}) => simulate({ ...DEFAULT_CONFIG, ...changes });
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

describe("hashing", () => {
  test.each([["", 0x811c9dc5], ["a", 0xe40c292c], ["foobar", 0xbf9cf968]])(
    "FNV-1a matches the published value for %p",
    (text, expected) => expect(fnv1a(text)).toBe(expected),
  );

  test("is a deterministic unsigned 32-bit integer", () => {
    for (const code of syntheticCodes(1_000, 1)) {
      const hash = hash32(code);
      expect(hash).toBe(hash32(code));
      expect(Number.isInteger(hash) && hash >= 0 && hash < 2 ** 32).toBe(true);
    }
  });

  test("spreads similar keys evenly (chi-squared test)", () => {
    const buckets = 64;
    const counts = countByOwner(range(64_000).map((i) => hash32(`link-${i}`) % buckets), buckets);
    const chiSquared = sum(counts.map((count) => (count - 1_000) ** 2 / 1_000));
    expect(chiSquared).toBeLessThan(103.4); // 63 degrees of freedom, p = 0.001
  });

  test("the dataset depends only on the seed and has no duplicates", () => {
    expect(syntheticCodes(500, 7)).toEqual(syntheticCodes(500, 7));
    expect(syntheticCodes(500, 7)).not.toEqual(syntheticCodes(500, 8));
    expect(new Set(syntheticCodes(20_000, 7)).size).toBe(20_000);
  });
});

describe("bucket mapping", () => {
  test("starts even and keeps neighbours together", () => {
    expect(assignEvenly(6, 3)).toEqual([0, 0, 1, 1, 2, 2]);
    expect(countByOwner(assignEvenly(256, 7), 7).every((n) => n === 36 || n === 37)).toBe(true);
  });

  test("adding an owner moves items only to it, and only its fair share", () => {
    const before = assignEvenly(256, 4);
    const after = rebalance(before, range(5));
    const moved = range(256).filter((item) => before[item] !== after[item]);
    expect(moved).toHaveLength(51); // floor(256 / 5)
    expect(moved.every((item) => after[item] === 4)).toBe(true);
    expect(movedShare(before, after)).toBeCloseTo(51 / 256);
  });

  test("removing an owner moves only its items and stays balanced", () => {
    const before = assignEvenly(100, 5);
    const after = rebalance(before, [0, 1, 3, 4]);
    before.forEach((owner, item) => {
      if (owner !== 2) expect(after[item]).toBe(owner);
    });
    expect(countByOwner(after, 5)).toEqual([25, 25, 0, 25, 25]);
  });

  test("changing nothing moves nothing", () => {
    const map = assignEvenly(64, 8);
    expect(rebalance(map, range(8))).toEqual(map);
  });
});

describe("hash ring", () => {
  test("adding a node moves keys only to the new node", () => {
    const [before, after] = [new HashRing(range(4)), new HashRing(range(5))];
    for (const hash of syntheticCodes(5_000, 3).map(hash32)) {
      const owner = after.ownerOf(hash);
      if (owner !== before.ownerOf(hash)) expect(owner).toBe(4);
    }
  });

  test("covers the whole circle, including past the last point", () => {
    const ring = new HashRing([0, 1], 1);
    expect(ring.ownerOf(0)).toBe(ring.ownerOf(2 ** 32 - 1));
    expect(() => new HashRing([])).toThrow(RangeError);
  });
});

describe("simulation", () => {
  test("gives the same result every time", () => expect(run()).toEqual(run()));

  test("every record is on exactly one shard and one node", () => {
    const result = run();
    expect(sum(result.recordsPerShard)).toBe(50_000);
    expect(sum(result.recordsPerNode)).toBe(50_000);
    for (const { recordsPerNode } of result.addNode.strategies) expect(sum(recordsPerNode)).toBe(50_000);
  });

  test("records are spread evenly over shards", () => {
    const average = 50_000 / 16;
    for (const count of run().recordsPerShard) expect(Math.abs(count - average) / average).toBeLessThan(0.1);
  });

  test("from 4 to 5 nodes, modulo moves about 80% and the others about 20%", () => {
    const [modulo, ring, buckets] = run({ shards: 64 }).addNode.strategies.map((s) => s.movedShare);
    expect(modulo).toBeCloseTo(0.8, 1);
    expect(ring).toBeGreaterThan(0.1);
    expect(ring).toBeLessThan(0.3);
    expect(buckets).toBeCloseTo(12 / 64, 1);
  });

  test("with fewer shards than nodes, a new node stays empty", () => {
    const { addNode } = run({ shards: 2, nodes: 4 });
    expect(addNode.movedShards).toEqual([]);
    expect(addNode.strategies[2]!.recordsPerNode[4]).toBe(0);
  });

  test("a new shard takes over whole buckets", () => {
    const { addShard } = run();
    expect(addShard.movedBuckets).toHaveLength(15); // floor(256 / 17)
    expect(addShard.movedBuckets.every((bucket) => addShard.shardOfBucket[bucket] === 16)).toBe(true);
    expect(addShard.movedShare).toBeLessThan(0.1);
    expect(addShard.moduloMovedShare).toBeGreaterThan(0.9);
  });

  test("a hot key overloads one shard, and more shards do not help", () => {
    for (const shards of [4, 64]) {
      const { hotKey } = run({ hotKeyShare: 0.5, shards });
      expect(sum(hotKey.requestsPerShard)).toBeCloseTo(10_000);
      expect(Math.max(...hotKey.requestsPerShard)).toBe(hotKey.requestsPerShard[hotKey.shard]);
      expect(hotKey.requestsPerShard[hotKey.shard]).toBeGreaterThan(5_000);
    }
  });

  test("the cache ratio decides how many reads reach the database", () => {
    const { cache, failure } = run({ cacheHitRatio: 0.9 });
    expect(cache.hits).toBeCloseTo(9_000);
    expect(cache.misses).toBeCloseTo(1_000);
    expect(sum(failure.readsBefore)).toBeCloseTo(1_000);
  });

  test("without copies a failed node loses its records; with copies another node takes over", () => {
    const alone = run({ replicas: 1, failedNode: 1 });
    expect(alone.failure.unavailableShare).toBeCloseTo(alone.recordsPerNode[1]! / 50_000);
    const copied = run({ replicas: 2, failedNode: 1 });
    expect(copied.failure.unavailableShare).toBe(0);
    expect(copied.failure.readsAfter[1]).toBe(0);
    expect(sum(copied.failure.readsAfter)).toBeCloseTo(sum(copied.failure.readsBefore));
    expect(copied.failure.readsAfter[2]).toBeGreaterThan(copied.failure.readsBefore[2]!);
  });

  test("invalid settings are corrected", () => {
    expect(
      normalize({ ...DEFAULT_CONFIG, records: 1e12, shards: 64, buckets: 16, nodes: 2, replicas: 3, failedNode: 9, cacheHitRatio: NaN }),
    ).toMatchObject({ records: 200_000, shards: 16, replicas: 2, failedNode: 1, cacheHitRatio: 0.9 });
  });
});
