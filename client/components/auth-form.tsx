"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "./auth";
import { Field } from "./field";

const TEXT = {
  login: { title: "Log in", button: "Log in", other: "New here?", link: "Create an account", href: "/register" },
  register: { title: "Create your account", button: "Create account", other: "Already registered?", link: "Log in", href: "/login" },
};

/** Only paths on this site, so a crafted link cannot send people elsewhere. */
function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next") ?? "";
  return /^\/(?![/\\])/.test(next) ? next : "/links";
}

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const { user, setUser } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<ApiError>();
  const [busy, setBusy] = useState(false);
  const text = TEXT[mode];

  useEffect(() => {
    if (user) router.replace(nextPath());
  }, [user, router]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError(undefined);
    try {
      setUser(await api[mode](String(data.get("email")), String(data.get("password"))));
    } catch (problem) {
      setError(problem as ApiError);
      setBusy(false);
    }
  }

  return (
    <main className="band narrow">
      <h1>{text.title}</h1>
      <form onSubmit={submit} className="panel stack">
        <Field label="Email" name="email" type="email" autoComplete="email" required errors={error?.fields.email} />
        <Field
          label="Password" name="password" type="password" required
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          minLength={mode === "register" ? 12 : undefined}
          hint={mode === "register" ? "At least 12 characters. A few random words work well." : undefined}
          errors={error?.fields.password}
        />
        {error && Object.keys(error.fields).length === 0 && <p className="error" role="alert">{error.message}</p>}
        <button className="primary" disabled={busy}>{busy ? "One moment…" : text.button}</button>
      </form>
      <p>{text.other} <Link href={text.href}>{text.link}</Link></p>
    </main>
  );
}
