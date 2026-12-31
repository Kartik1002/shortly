"use client";
import { type FormEvent, useRef, useState } from "react";
import { api, type ApiError, type ShortUrl } from "@/lib/api";
import { Field } from "./field";

export function CreateLink({ onCreated }: { onCreated(url: ShortUrl): void }) {
  const [error, setError] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  // The key stays the same until the form changes. If the answer gets lost and
  // the person presses the button again, no second link is created.
  const key = useRef<string>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    setBusy(true);
    setError(undefined);
    try {
      const url = await api.createUrl(
        {
          destinationUrl: text("destinationUrl"),
          redirectStatus: text("redirectStatus") === "307" ? 307 : 302,
          ...(text("alias") && { alias: text("alias") }),
          ...(text("expiresAt") && { expiresAt: new Date(text("expiresAt")).toISOString() }),
        },
        (key.current ??= crypto.randomUUID()),
      );
      key.current = null;
      form.reset();
      onCreated(url);
    } catch (problem) {
      setError(problem as ApiError);
    } finally {
      setBusy(false);
    }
  }

  const fields = error?.fields ?? {};
  const optionErrors = Boolean(fields.alias ?? fields.expiresAt);
  return (
    <form className="panel create" onSubmit={submit} onChange={() => (key.current = null)}>
      <Field label="Long address" name="destinationUrl" type="url" placeholder="https://" required maxLength={2048} errors={fields.destinationUrl} />
      <button className="primary" disabled={busy}>{busy ? "Shortening…" : "Shorten"}</button>
      <details className="options" open={optionErrors || undefined}>
        <summary>Options</summary>
        <div>
          <Field label="Custom ending" name="alias" pattern="[0-9A-Za-z_\-]{3,32}" maxLength={32} autoComplete="off" hint="3 to 32 letters, digits, - or _" errors={fields.alias} />
          <Field label="Expires" name="expiresAt" type="datetime-local" hint="Optional, in your time zone" errors={fields.expiresAt} />
          <RedirectSelect />
        </div>
      </details>
      {error && Object.keys(fields).length === 0 && <p className="error options" role="alert">{error.message}</p>}
    </form>
  );
}

export function RedirectSelect({ value = 302 }: { value?: 302 | 307 }) {
  return (
    <div className="field">
      <label htmlFor="redirectStatus">Redirect type</label>
      <select id="redirectStatus" name="redirectStatus" defaultValue={value}>
        <option value="302">302, for normal links</option>
        <option value="307">307, keeps the request method</option>
      </select>
    </div>
  );
}
