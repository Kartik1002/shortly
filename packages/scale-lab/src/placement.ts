import { hash32 } from "./hash";

/** `owners[item]` is the owner of that item, for example `shardOfBucket[17]`. */
export type OwnerMap = readonly number[];

/** The simplest rule. Almost every key moves when `count` changes. */
export const moduloOwner = (hash: number, count: number): number => hash % count;

/**
 * Consistent hashing: every node gets many points on a circle of hash values.
 * A key belongs to the next point clockwise.
 */
export class HashRing {
  private readonly points: Array<{ position: number; node: number }>;

  constructor(nodes: readonly number[], pointsPerNode = 128) {
    if (nodes.length === 0) throw new RangeError("The ring needs at least one node");
    this.points = nodes
      .flatMap((node) =>
        Array.from({ length: pointsPerNode }, (_, i) => ({ position: hash32(`node-${node}#${i}`), node })),
      )
      .sort((a, b) => a.position - b.position || a.node - b.node);
  }

  ownerOf(hash: number): number {
    let low = 0;
    let high = this.points.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.points[middle]!.position < hash) low = middle + 1;
      else high = middle;
    }
    return this.points[low % this.points.length]!.node; // Past the end: start again.
  }
}

/** Neighbouring items share an owner: [0, 0, 1, 1, 2, 2]. */
export function assignEvenly(items: number, owners: number): number[] {
  return Array.from({ length: items }, (_, item) => Math.floor((item * owners) / items));
}

/**
 * Changes the set of owners and moves as few items as possible: first the
 * items whose owner is gone, then single items from the fullest to the emptiest
 * owner until their sizes differ by at most one.
 */
export function rebalance(current: OwnerMap, owners: readonly number[]): number[] {
  if (owners.length === 0) throw new RangeError("At least one owner is required");
  const next = [...current];
  const held = new Map<number, number[]>(owners.map((owner) => [owner, []]));
  const homeless: number[] = [];
  next.forEach((owner, item) => (held.get(owner) ?? homeless).push(item));

  const bySize = (direction: 1 | -1) =>
    [...held].reduce((best, entry) => ((entry[1].length - best[1].length) * direction > 0 ? entry : best));
  const give = (item: number) => {
    const [owner, items] = bySize(-1);
    items.push(item);
    next[item] = owner;
  };
  homeless.forEach(give);
  while (bySize(1)[1].length - bySize(-1)[1].length > 1) give(bySize(1)[1].pop()!);
  return next;
}

/** Share of items whose owner differs, from 0 to 1. */
export function movedShare(before: OwnerMap, after: OwnerMap): number {
  if (before.length === 0) return 0;
  return before.filter((owner, item) => owner !== after[item]).length / before.length;
}

export function countByOwner(owners: Iterable<number>, count: number): number[] {
  const totals = Array<number>(count).fill(0);
  for (const owner of owners) totals[owner] = (totals[owner] ?? 0) + 1;
  return totals;
}
