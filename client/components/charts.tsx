"use client";
import { type PointerEvent, useState } from "react";
import { compact, day, number } from "@/lib/format";

const WIDTH = 760;
const HEIGHT = 240;
const EDGE = { top: 16, right: 16, bottom: 28, left: 46 };

/** Rounds up to 1, 2 or 5 times a power of ten, so the axis has clean numbers. */
function niceMax(value: number): number {
  const step = 10 ** Math.floor(Math.log10(Math.max(value, 1)));
  const factor = [1, 2, 5, 10].find((f) => f * step >= value) ?? 10;
  return Math.max(4, factor * step);
}

export function ClickChart({ series }: { series: Array<{ start: string; clicks: number }> }) {
  const [active, setActive] = useState<number | null>(null);
  const max = niceMax(Math.max(...series.map(({ clicks }) => clicks)));
  const innerWidth = WIDTH - EDGE.left - EDGE.right;
  const x = (i: number) => EDGE.left + (series.length > 1 ? (i / (series.length - 1)) * innerWidth : innerWidth / 2);
  const y = (clicks: number) => HEIGHT - EDGE.bottom - (clicks / max) * (HEIGHT - EDGE.top - EDGE.bottom);
  const line = series.map(({ clicks }, i) => `${i ? "L" : "M"}${x(i)} ${y(clicks)}`).join("");
  const point = active === null ? undefined : series[active];
  const labels = [0, Math.floor((series.length - 1) / 2), series.length - 1];

  function move(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const position = ((event.clientX - box.left) / box.width) * WIDTH - EDGE.left;
    const index = Math.round((position / innerWidth) * (series.length - 1));
    setActive(Math.min(series.length - 1, Math.max(0, index)));
  }

  return (
    <div className="chart">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Clicks per day. The table below has every value."
        onPointerMove={move} onPointerLeave={() => setActive(null)}>
        {[0, max / 2, max].map((tick) => (
          <g key={tick}>
            <line x1={EDGE.left} x2={WIDTH - EDGE.right} y1={y(tick)} y2={y(tick)} stroke="var(--line)" />
            <text x={EDGE.left - 8} y={y(tick) + 4} textAnchor="end">{compact(tick)}</text>
          </g>
        ))}
        <path d={`${line}L${x(series.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} fill="var(--series)" opacity=".1" />
        <path d={line} fill="none" stroke="var(--series)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        {[...new Set(labels)].map((i) => series[i] && (
          <text key={i} x={x(i)} y={HEIGHT - 6} textAnchor={i === 0 ? "start" : i === series.length - 1 ? "end" : "middle"}>
            {day(series[i].start)}
          </text>
        ))}
        {point && active !== null && (
          <>
            <line x1={x(active)} x2={x(active)} y1={EDGE.top} y2={y(0)} stroke="var(--quiet)" />
            <circle cx={x(active)} cy={y(point.clicks)} r="5" fill="var(--series)" stroke="var(--surface)" strokeWidth="2" />
          </>
        )}
      </svg>
      {point && active !== null && (
        <div className="tip" style={{ left: `clamp(70px, ${(x(active) / WIDTH) * 100}%, calc(100% - 70px))`, top: `${(y(point.clicks) / HEIGHT) * 100 - 4}%` }}>
          {day(point.start)}: {number(point.clicks)}
        </div>
      )}
      <details>
        <summary>Show as table</summary>
        <div className="scroll">
          <table>
            <thead><tr><th>Day (UTC)</th><th>Clicks</th></tr></thead>
            <tbody>{series.map(({ start, clicks }) => <tr key={start}><td>{day(start)}</td><td>{number(clicks)}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export interface Bar {
  name: string;
  value: number;
  /** Text shown instead of the plain number. */
  label?: string;
  hot?: boolean;
}

/** Every bar shows its value, so no separate table is needed. */
export function BarList({ bars, empty = "No data yet" }: { bars: Bar[]; empty?: string }) {
  const max = Math.max(...bars.map(({ value }) => value), 0);
  if (bars.length === 0) return <p className="quiet">{empty}</p>;
  return (
    <ul className="bars">
      {bars.map(({ name, value, label, hot }) => (
        <li key={name} title={`${name}: ${label ?? number(value)}`}>
          <span className="name">{name}</span>
          <span className={hot ? "bar hot" : "bar"} style={{ width: `${max ? (value / max) * 100 : 0}%` }} />
          <span className="value">{label ?? compact(value)}</span>
        </li>
      ))}
    </ul>
  );
}
