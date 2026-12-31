import { hash32, syntheticCodes } from "./hash";
import { assignEvenly, countByOwner, HashRing, moduloOwner, movedShare, rebalance } from "./placement";

export interface ScaleLabConfig {
  /** Synthetic links that are really generated and hashed. */
  records: number;
  buckets: number;
  shards: number;
  nodes: number;
  /** Copies of each shard, including the primary. */
  replicas: number;
  /** 0 to 1. An input, not a result: this lab does not run a cache. */
  cacheHitRatio: number;
  /** Share of all requests that go to one single link, 0 to 1. */
  hotKeyShare: number;
  requestsPerSecond: number;
  /** Which node fails. */
  failedNode: number;
  seed: number;
}

export const DEFAULT_CONFIG: ScaleLabConfig = {
  records: 50_000,
  buckets: 256,
  shards: 16,
  nodes: 4,
  replicas: 2,
  cacheHitRatio: 0.9,
  hotKeyShare: 0.3,
  requestsPerSecond: 10_000,
  failedNode: 0,
  seed: 42,
};

export const LIMITS = {
  records: [1_000, 200_000],
  buckets: [16, 1_024],
  shards: [1, 64],
  nodes: [2, 12],
  replicas: [1, 3],
  cacheHitRatio: [0, 1],
  hotKeyShare: [0, 0.95],
  requestsPerSecond: [100, 1_000_000],
} as const;

export interface Movement {
  strategy: "modulo" | "ring" | "buckets";
  movedShare: number;
  recordsPerNode: number[];
}

export interface ScaleLabResult {
  config: ScaleLabConfig;
  /** Fixed for ever: bucket = hash % buckets. The two maps below can change. */
  shardOfBucket: number[];
  nodeOfShard: number[];
  recordsPerShard: number[];
  recordsPerNode: number[];
  addNode: { nodeOfShard: number[]; movedShards: number[]; strategies: Movement[] };
  addShard: { shardOfBucket: number[]; movedBuckets: number[]; movedShare: number; moduloMovedShare: number };
  hotKey: { code: string; bucket: number; shard: number; node: number; requestsPerShard: number[]; requestsPerNode: number[] };
  cache: { hits: number; misses: number };
  failure: {
    /** Share of records nobody can serve. */
    unavailableShare: number;
    /** null: no copy survived. */
    nodeOfShardAfter: Array<number | null>;
    /** Database requests per node, with this cache hit ratio. */
    readsBefore: number[];
    readsAfter: number[];
  };
}

/** Pure and deterministic: the same configuration always gives the same result. */
export function simulate(input: ScaleLabConfig): ScaleLabResult {
  const config = normalize(input);
  const { records, buckets, shards, nodes, seed, requestsPerSecond, cacheHitRatio, hotKeyShare } = config;
  const codes = syntheticCodes(records, seed);
  const hashes = codes.map(hash32);

  const bucketOf = hashes.map((hash) => hash % buckets);
  const shardOfBucket = assignEvenly(buckets, shards);
  // Round robin, so neighbouring shards live on different nodes.
  const nodeOfShard = Array.from({ length: shards }, (_, shard) => shard % nodes);
  const shardOf = bucketOf.map((bucket) => shardOfBucket[bucket]!);
  const nodeOf = shardOf.map((shard) => nodeOfShard[shard]!);
  const recordsPerShard = countByOwner(shardOf, shards);

  // One more node, with three different placement rules for the same records.
  const nodeIds = range(nodes);
  const grownNodes = range(nodes + 1);
  const grownNodeOfShard = rebalance(nodeOfShard, grownNodes);
  const [ring, grownRing] = [new HashRing(nodeIds), new HashRing(grownNodes)];
  const movement = (strategy: Movement["strategy"], before: number[], after: number[]): Movement => ({
    strategy,
    movedShare: movedShare(before, after),
    recordsPerNode: countByOwner(after, nodes + 1),
  });

  // One more shard: whole buckets move, and no key is hashed again.
  const grownShardOfBucket = rebalance(shardOfBucket, range(shards + 1));

  // Every link gets an equal share of the traffic that is not hot.
  const hotBucket = bucketOf[0]!;
  const hotShard = shardOfBucket[hotBucket]!;
  const requestsPerShard = recordsPerShard.map(
    (count, shard) =>
      requestsPerSecond * ((1 - hotKeyShare) * (count / records) + (shard === hotShard ? hotKeyShare : 0)),
  );
  const perNode = (map: ReadonlyArray<number | null>, factor = 1) => {
    const totals = Array<number>(nodes).fill(0);
    map.forEach((node, shard) => {
      if (node !== null) totals[node]! += requestsPerShard[shard]! * factor;
    });
    return totals;
  };

  // Copies live on the following nodes; the first survivor takes over.
  const nodeOfShardAfter = nodeOfShard.map(
    (primary) =>
      range(config.replicas)
        .map((copy) => (primary + copy) % nodes)
        .find((node) => node !== config.failedNode) ?? null,
  );
  const lost = recordsPerShard.reduce((sum, count, shard) => sum + (nodeOfShardAfter[shard] === null ? count : 0), 0);

  return {
    config,
    shardOfBucket,
    nodeOfShard,
    recordsPerShard,
    recordsPerNode: countByOwner(nodeOf, nodes),
    addNode: {
      nodeOfShard: grownNodeOfShard,
      movedShards: changed(nodeOfShard, grownNodeOfShard),
      strategies: [
        movement("modulo", hashes.map((h) => moduloOwner(h, nodes)), hashes.map((h) => moduloOwner(h, nodes + 1))),
        movement("ring", hashes.map((h) => ring.ownerOf(h)), hashes.map((h) => grownRing.ownerOf(h))),
        movement("buckets", nodeOf, shardOf.map((shard) => grownNodeOfShard[shard]!)),
      ],
    },
    addShard: {
      shardOfBucket: grownShardOfBucket,
      movedBuckets: changed(shardOfBucket, grownShardOfBucket),
      movedShare: movedShare(shardOf, bucketOf.map((bucket) => grownShardOfBucket[bucket]!)),
      moduloMovedShare: movedShare(
        hashes.map((h) => moduloOwner(h, shards)),
        hashes.map((h) => moduloOwner(h, shards + 1)),
      ),
    },
    hotKey: {
      code: codes[0]!,
      bucket: hotBucket,
      shard: hotShard,
      node: nodeOfShard[hotShard]!,
      requestsPerShard,
      requestsPerNode: perNode(nodeOfShard),
    },
    cache: { hits: requestsPerSecond * cacheHitRatio, misses: requestsPerSecond * (1 - cacheHitRatio) },
    failure: {
      unavailableShare: lost / records,
      nodeOfShardAfter,
      readsBefore: perNode(nodeOfShard, 1 - cacheHitRatio),
      readsAfter: perNode(nodeOfShardAfter, 1 - cacheHitRatio),
    },
  };
}

/** Keeps every value inside its limits and the values consistent with each other. */
export function normalize(input: ScaleLabConfig): ScaleLabConfig {
  const clamp = (name: keyof typeof LIMITS) => {
    const [low, high] = LIMITS[name];
    const value = Number.isFinite(input[name]) ? input[name] : DEFAULT_CONFIG[name];
    return Math.min(high, Math.max(low, value));
  };
  const whole = (name: keyof typeof LIMITS) => Math.round(clamp(name));
  const buckets = whole("buckets");
  const nodes = whole("nodes");
  const failedNode = Number.isFinite(input.failedNode) ? Math.trunc(input.failedNode) : 0;
  return {
    records: whole("records"),
    buckets,
    shards: Math.min(whole("shards"), buckets),
    nodes,
    replicas: Math.min(whole("replicas"), nodes),
    cacheHitRatio: clamp("cacheHitRatio"),
    hotKeyShare: clamp("hotKeyShare"),
    requestsPerSecond: whole("requestsPerSecond"),
    failedNode: Math.min(nodes - 1, Math.max(0, failedNode)),
    seed: Number.isFinite(input.seed) ? input.seed >>> 0 : DEFAULT_CONFIG.seed,
  };
}

const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const changed = (before: number[], after: number[]) =>
  range(before.length).filter((item) => before[item] !== after[item]);
