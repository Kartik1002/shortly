"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { RequireUser } from "@/components/auth";
import { CopyButton } from "@/components/copy-button";
import { RedirectSelect } from "@/components/create-link";
import { Field } from "@/components/field";
import { RangePicker, Report, useReport } from "@/components/report";
import { StatusBadge } from "@/components/status-badge";
import { api, type ApiError, type ShortUrl } from "@/lib/api";
import { dateTime, toLocalInput, withoutProtocol } from "@/lib/format";

export default function Page() {
  const { code } = useParams<{ code: string }>();
  return <RequireUser><Details code={code} key={code} /></RequireUser>;
}

function Details({ code }: { code: string }) {
  const [url, setUrl] = useState<ShortUrl>();
  const [error, setError] = useState<string>();
  const report = useReport(useCallback((from: string, to: string) => api.urlAnalytics(code, from, to), [code]));
  useEffect(() => {
    api.getUrl(code).then(setUrl, (problem: ApiError) => setError(problem.message));
  }, [code]);

  if (error) return <main className="band"><h1>Link not available</h1><p>{error}</p><Link href="/links">Back to your links</Link></main>;
  if (!url) return <main className="band"><p className="quiet" role="status">Loading…</p></main>;
  return (
    <main className="band">
      <div className="head">
        <div>
          <h1>{withoutProtocol(url.shortUrl)}</h1>
          <span className="quiet">Created {dateTime(url.createdAt)}</span><StatusBadge url={url} />
        </div>
        <div className="actions"><CopyButton text={url.shortUrl} /><Link className="button" href="/links">All links</Link></div>
      </div>
      {/* A new version means new default values, so the form starts again. */}
      <EditForm key={url.version} url={url} onSaved={setUrl} />
      <div className="head"><h2>Analytics</h2><RangePicker days={report.days} onChange={report.setDays} /></div>
      {report.error && <p className="error" role="alert">{report.error}</p>}
      {report.data && <Report data={report.data} />}
    </main>
  );
}

function EditForm({ url, onSaved }: { url: ShortUrl; onSaved(url: ShortUrl): void }) {
  const [error, setError] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  const oldExpiry = toLocalInput(url.expiresAt);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const expiry = String(data.get("expiresAt"));
    setBusy(true);
    setError(undefined);
    try {
      onSaved(
        await api.updateUrl(url.code, {
          destinationUrl: String(data.get("destinationUrl")),
          redirectStatus: data.get("redirectStatus") === "307" ? 307 : 302,
          // Sent only when changed: an old date in the past would be rejected.
          ...(expiry !== oldExpiry && { expiresAt: expiry ? new Date(expiry).toISOString() : null }),
          version: url.version,
        }),
      );
    } catch (problem) {
      setError(problem as ApiError);
      setBusy(false);
    }
  }
  return (
    <form className="panel stack" onSubmit={submit}>
      <Field label="Leads to" name="destinationUrl" type="url" required defaultValue={url.destinationUrl} errors={error?.fields.destinationUrl} />
      <div className="grid2">
        <Field label="Expires" name="expiresAt" type="datetime-local" defaultValue={oldExpiry} hint="Leave empty to keep it for ever" errors={error?.fields.expiresAt} />
        <RedirectSelect value={url.redirectStatus} />
      </div>
      {error && Object.keys(error.fields).length === 0 && <p className="error" role="alert">{error.message}</p>}
      <div className="actions"><button className="primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button></div>
    </form>
  );
}
