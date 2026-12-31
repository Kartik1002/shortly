"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { RequireUser } from "@/components/auth";
import { CopyButton } from "@/components/copy-button";
import { CreateLink } from "@/components/create-link";
import { StatusBadge } from "@/components/status-badge";
import { api, type ApiError, type ShortUrl } from "@/lib/api";
import { withoutProtocol } from "@/lib/format";

export default function Page() {
  return <RequireUser><Links /></RequireUser>;
}

function Links() {
  const [items, setItems] = useState<ShortUrl[]>();
  const [cursor, setCursor] = useState<string | null>(null);
  const [created, setCreated] = useState<ShortUrl>();
  const [error, setError] = useState<string>();
  const [doomed, setDoomed] = useState<ShortUrl>();
  const dialog = useRef<HTMLDialogElement>(null);

  const load = useCallback(async (after?: string) => {
    try {
      const page = await api.listUrls(after);
      setItems((old) => (after ? [...(old ?? []), ...page.items] : page.items));
      setCursor(page.nextCursor);
      setError(undefined);
    } catch (problem) {
      setError((problem as ApiError).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const replace = (code: string, next?: ShortUrl) =>
    setItems((old) => old?.flatMap((item) => (item.code === code ? (next ? [next] : []) : [item])));
  async function act(action: () => Promise<void>) {
    try {
      await action();
      setError(undefined);
    } catch (problem) {
      setError((problem as ApiError).message);
    }
  }
  const toggle = ({ code, status, version }: ShortUrl) =>
    act(async () => replace(code, await api.updateUrl(code, { status: status === "ACTIVE" ? "DISABLED" : "ACTIVE", version })));
  const remove = ({ code }: ShortUrl) =>
    act(async () => {
      await api.deleteUrl(code);
      replace(code);
      if (created?.code === code) setCreated(undefined);
    });

  return (
    <main className="band">
      <div className="head"><h1>Your links</h1></div>
      <CreateLink onCreated={(url) => { setCreated(url); setItems((old) => [url, ...(old ?? [])]); }} />
      {created && (
        <div className="notice" role="status">
          <span>Your link is ready: <strong>{withoutProtocol(created.shortUrl)}</strong></span>
          <CopyButton text={created.shortUrl} />
        </div>
      )}
      {error && <p className="error" role="alert">{error} <button className="text" onClick={() => void load()}>Reload the list</button></p>}
      {!items && !error && <p className="quiet" role="status">Loading…</p>}
      {items?.length === 0 && <p className="quiet">No links yet. Paste a long address above to make your first one.</p>}
      {items && items.length > 0 && (
        <ul className="links">
          {items.map((url) => (
            <li key={url.shortUrl}>
              <div>
                <a className="short" href={url.shortUrl} target="_blank" rel="noreferrer">{withoutProtocol(url.shortUrl)}</a>
                <StatusBadge url={url} />
                <span className="to" title={url.destinationUrl}>{withoutProtocol(url.destinationUrl)}</span>
              </div>
              <div className="actions">
                <CopyButton text={url.shortUrl} />
                <Link className="button" href={`/links/${url.code}`}>Details</Link>
                {url.status !== "EXPIRED" && <button onClick={() => void toggle(url)}>{url.status === "ACTIVE" ? "Pause" : "Resume"}</button>}
                <button className="danger" onClick={() => { setDoomed(url); dialog.current?.showModal(); }}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {cursor && <p><button onClick={() => void load(cursor)}>Show more</button></p>}

      <dialog ref={dialog} aria-labelledby="delete-title">
        <h2 id="delete-title">Delete this link?</h2>
        <p>{doomed && withoutProtocol(doomed.shortUrl)} will stop working, and its ending can never be used again.</p>
        <form method="dialog" className="actions">
          <button autoFocus>Keep it</button>
          <button className="danger" onClick={() => doomed && void remove(doomed)}>Delete link</button>
        </form>
      </dialog>
    </main>
  );
}
