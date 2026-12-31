"use client";
import { DEFAULT_CONFIG, LIMITS, normalize, type ScaleLabConfig, simulate } from "@shortly/scale-lab";
import { type CSSProperties, type ReactNode, useDeferredValue, useMemo, useState } from "react";
import { compact, number, percent } from "@/lib/format";
import { BarList } from "./charts";

type Key = keyof typeof LIMITS;
const CONTROLS: Array<{ key: Key; label: string; step: number; share?: boolean }> = [
  { key: "records", label: "Records", step: 1_000 },
  { key: "buckets", label: "Virtual buckets", step: 16 },
  { key: "shards", label: "Logical shards", step: 1 },
  { key: "nodes", label: "Database nodes", step: 1 },
  { key: "replicas", label: "Copies of each shard", step: 1 },
  { key: "cacheHitRatio", label: "Cache hit ratio", step: 0.01, share: true },
  { key: "hotKeyShare", label: "Traffic to one hot link", step: 0.05, share: true },
  { key: "requestsPerSecond", label: "Requests per second", step: 100 },
];
const STRATEGY = { modulo: "Modulo: hash % nodes", ring: "Consistent hashing", buckets: "Buckets and shards" };

export function ScaleLab() {
  const [config, setConfig] = useState<ScaleLabConfig>(DEFAULT_CONFIG);
  // Dragging stays smooth, because the charts may follow a little later.
  const deferred = useDeferredValue(config);
  const result = useMemo(() => simulate(deferred), [deferred]);
  const change = (changes: Partial<ScaleLabConfig>) => setConfig((old) => normalize({ ...old, ...changes }));

  const { nodes, records, shards } = result.config;
  const { addNode, addShard, hotKey, cache, failure } = result;
  const failed = result.config.failedNode;
  const [modulo, , bucketStrategy] = addNode.strategies;

  return (
    <main className="band">
      <h1>Scale Lab</h1>
      <p>One database works well for Shortly today. This page shows what would change if the data had to live on many servers.</p>
      <p className="simulated">Everything here is simulated in your browser with made-up links. These are not measurements of Shortly.</p>
      <div className="lab">
        <form className="panel stack controls" aria-label="Simulation settings">
          {CONTROLS.map(({ key, label, step, share }) => (
            <div key={key}>
              <div className="row"><label htmlFor={key}>{label}</label><output htmlFor={key}>{share ? percent(config[key]) : number(config[key])}</output></div>
              <input id={key} type="range" min={LIMITS[key][0]} max={LIMITS[key][1]} step={step} value={config[key]}
                onChange={(event) => change({ [key]: Number(event.target.value) })} />
            </div>
          ))}
          <button type="button" onClick={() => setConfig(DEFAULT_CONFIG)}>Reset</button>
        </form>

        <div>
          <Section title="Which shard does a link belong to?"
            text={<>Hash the code, then take the remainder: <code>bucket = hash % {result.config.buckets}</code>. Each bucket belongs to one logical shard. A good hash fills the shards almost equally.</>}>
            <h3>Simulated records per shard</h3>
            <BarList bars={result.recordsPerShard.map((value, shard) => ({ name: `Shard ${shard}`, value }))} />
          </Section>

          <Section title="Logical shards are not servers"
            text={<>A shard is only a label for a group of links. A node is a real machine. {shards} shards live on {nodes} nodes, and a shard can move without hashing any link again.</>}>
            <Nodes map={result.nodeOfShard} count={nodes} />
          </Section>

          <Section title={`Adding node ${nodes}`}
            text={<>With the modulo rule, {percent(modulo!.movedShare)} of the records must move, because the divisor changes. With buckets and shards, {percent(bucketStrategy!.movedShare)} move, and only to the new node.</>}>
            <h3>Simulated share of records that move</h3>
            <BarList bars={addNode.strategies.map(({ strategy, movedShare }) => ({
              name: STRATEGY[strategy], value: movedShare, label: percent(movedShare), hot: strategy === "modulo",
            }))} />
            <h3 style={{ marginTop: 20 }}>Shards after adding the node</h3>
            <Legend items={[["var(--sign)", "Moved shard"]]} />
            <Nodes map={addNode.nodeOfShard} count={nodes + 1} moved={addNode.movedShards} added={nodes} />
            {addNode.movedShards.length === 0 && <p>The new node stays empty. A shard cannot be split between nodes, so there must be more shards than nodes.</p>}
          </Section>

          <Section title="Adding a shard: whole buckets move"
            text={<>A new shard takes {addShard.movedBuckets.length} buckets from the others, which is {percent(addShard.movedShare)} of the records. Calculating <code>hash % shards</code> without buckets would move {percent(addShard.moduloMovedShare)}.</>}>
            <Legend items={[["var(--highlight)", "Moved bucket"], ["var(--series)", "Bucket that stays; shades separate neighbouring shards"]]} />
            <div className="buckets" role="img" aria-label={`${addShard.movedBuckets.length} of ${addShard.shardOfBucket.length} buckets move`}>
              {addShard.shardOfBucket.map((shard, bucket) => (
                <i key={bucket} title={`Bucket ${bucket}: shard ${result.shardOfBucket[bucket]}${shard === result.shardOfBucket[bucket] ? "" : ` → ${shard}`}`}
                  className={shard !== result.shardOfBucket[bucket] ? "moved" : shard % 2 ? "alt" : undefined} />
              ))}
            </div>
          </Section>

          <Section title="One hot link"
            text={<>Link <code>{hotKey.code}</code> gets {percent(result.config.hotKeyShare)} of all requests, and all of them go to shard {hotKey.shard}. More shards do not help, because one link cannot be split. Caching it does.</>}>
            <h3>Simulated requests per second by shard, before caching</h3>
            <Legend items={[["var(--highlight)", "Shard with the hot link"], ["var(--series)", "Other shards"]]} />
            <BarList bars={hotKey.requestsPerShard.map((value, shard) => ({ name: `Shard ${shard}`, value, hot: shard === hotKey.shard }))} />
          </Section>

          <Section title="What the cache saves"
            text={<>You choose the hit ratio on this page; it is not measured. At {percent(result.config.cacheHitRatio)}, about {compact(cache.misses)} of {compact(result.config.requestsPerSecond)} requests per second still reach the databases.</>}>
            <h3>Estimated requests per second</h3>
            <BarList bars={[{ name: "Cache hits", value: cache.hits }, { name: "Cache misses", value: cache.misses, hot: true }]} />
          </Section>

          <Section title="A node fails"
            text={failure.unavailableShare > 0
              ? <>With one copy per shard, {percent(failure.unavailableShare)} of the links stop working until node {failed} returns.</>
              : <>Each shard has {result.config.replicas} copies, so the next node takes over and serves its own shards as well.</>}>
            <div className="field" style={{ maxWidth: 220, marginBottom: 16 }}>
              <label htmlFor="failedNode">Failing node</label>
              <select id="failedNode" value={config.failedNode} onChange={(event) => change({ failedNode: Number(event.target.value) })}>
                {Array.from({ length: config.nodes }, (_, node) => <option key={node} value={node}>Node {node}</option>)}
              </select>
            </div>
            <Nodes map={failure.nodeOfShardAfter} count={nodes} down={failed}
              moved={result.nodeOfShard.flatMap((node, shard) => (node === failed ? [shard] : []))} />
            <h3>Estimated database reads per second after the failure</h3>
            <BarList bars={failure.readsAfter.map((value, node) => ({ name: node === failed ? `Node ${node} (down)` : `Node ${node}`, value }))} />
            <h3 style={{ marginTop: 20 }}>What copies cost</h3>
            <ul>
              <li><strong>Asynchronous copies</strong> keep writes fast, but the last writes can be lost when the primary fails.</li>
              <li><strong>Synchronous copies</strong> lose nothing that was confirmed, but every write waits for a second server.</li>
              <li><strong>Automatic failover</strong> is quick, but a wrong decision can leave two primaries accepting different data.</li>
              <li><strong>Spare capacity</strong> is needed on every node, because it may have to do another node’s work.</li>
            </ul>
          </Section>

          <Section title="What this leaves out" text="">
            <ul>
              <li>It hashes {number(records)} made-up links. It does not store them, run a database or send any traffic.</li>
              <li>Apart from the hot link, every link gets the same traffic. Real traffic is much less even.</li>
              <li>Moving data and failing over take no time here. In reality both are slow and risky.</li>
              <li>Network delay, replication lag, disk speed and cost are missing.</li>
            </ul>
          </Section>
        </div>
      </div>
    </main>
  );
}

function Section({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  return <section className="panel"><h2>{title}</h2>{text && <p>{text}</p>}{children}</section>;
}

function Legend({ items }: { items: Array<[color: string, text: string]> }) {
  return <p className="legend">{items.map(([color, text]) => <span key={text} style={{ "--c": color } as CSSProperties}>{text}</span>)}</p>;
}

function Nodes({ map, count, moved = [], added, down }: {
  map: Array<number | null>; count: number; moved?: number[]; added?: number; down?: number;
}) {
  const isMoved = new Set(moved);
  return (
    <div className="nodes">
      {Array.from({ length: count }, (_, node) => (
        <div key={node} className={`node${node === added ? " new" : ""}${node === down ? " down" : ""}`}>
          <h3>Node {node}{node === added && " (new)"}{node === down && " (down)"}</h3>
          <div className="chips">
            {map.map((owner, shard) => owner === node && <span key={shard} className={isMoved.has(shard) ? "moved" : undefined}>S{shard}</span>)}
          </div>
        </div>
      ))}
    </div>
  );
}
