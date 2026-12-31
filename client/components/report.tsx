"use client";
import { useEffect, useState } from "react";
import { type Analytics, ApiError } from "@/lib/api";
import { number } from "@/lib/format";
import { BarList, ClickChart } from "./charts";

const DAYS = [7, 30, 90, 365];
const utcDay = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Loads a report for the chosen number of days. `load` must keep its identity. */
export function useReport<T extends Analytics>(load: (from: string, to: string) => Promise<T>) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true; // Ignores an old answer that arrives after a new one.
    load(utcDay(days - 1), utcDay(0)).then(
      (report) => { if (current) { setData(report); setError(undefined); } },
      (problem: ApiError) => { if (current) setError(problem.message); },
    );
    return () => { current = false; };
  }, [load, days]);
  return { days, setDays, data, error };
}

export function RangePicker({ days, onChange }: { days: number; onChange(days: number): void }) {
  return (
    <div>
      <label htmlFor="range">Period</label>
      <select id="range" value={days} onChange={(event) => onChange(Number(event.target.value))}>
        {DAYS.map((count) => <option key={count} value={count}>Last {count} days</option>)}
      </select>
    </div>
  );
}

export function Report({ data }: { data: Analytics }) {
  const bars = (rows: Analytics["devices"]) => rows.map(({ value, clicks }) => ({ name: capitalize(value), value: clicks }));
  return (
    <>
      <section className="panel">
        <h2>Clicks per day</h2>
        <p><span className="big">{number(data.totalClicks)}</span> <span className="quiet">in this period</span></p>
        <ClickChart series={data.series} />
        <small className="quiet">Days are in UTC. New clicks can take a few seconds to appear.</small>
      </section>
      <div className="grid2">
        <section className="panel"><h2>Devices</h2><BarList bars={bars(data.devices)} empty="No clicks in this period" /></section>
        <section className="panel">
          <h2>Where clicks came from</h2>
          <BarList bars={data.referrers.map(({ value, clicks }) => ({ name: value === "direct" ? "Direct or unknown" : value, value: clicks }))} empty="No clicks in this period" />
        </section>
      </div>
    </>
  );
}
