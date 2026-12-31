"use client";
import Link from "next/link";
import { RequireUser } from "@/components/auth";
import { RangePicker, Report, useReport } from "@/components/report";
import { api } from "@/lib/api";
import { number, withoutProtocol } from "@/lib/format";

export default function Page() {
  return <RequireUser><Overview /></RequireUser>;
}

function Overview() {
  const { days, setDays, data, error } = useReport(api.overview);
  return (
    <main className="band">
      <div className="head"><h1>Analytics</h1><RangePicker days={days} onChange={setDays} /></div>
      {error && <p className="error" role="alert">{error}</p>}
      {!data && !error && <p className="quiet" role="status">Loading…</p>}
      {data && (
        <>
          <Report data={data} />
          <section className="panel" style={{ marginTop: 20 }}>
            <h2>Most visited links</h2>
            {data.topUrls.length === 0 ? <p className="quiet">No clicks in this period</p> : (
              <div className="scroll">
                <table>
                  <thead><tr><th>Link</th><th>Leads to</th><th>Clicks</th></tr></thead>
                  <tbody>
                    {data.topUrls.map((url) => (
                      <tr key={url.shortUrl}>
                        <td><Link href={`/links/${url.code}`}>{url.code}</Link></td>
                        <td style={{ overflowWrap: "anywhere" }}>{withoutProtocol(url.destinationUrl)}</td>
                        <td>{number(url.clicks)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </main>
  );
}
