"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "./auth";
import { ThemePicker } from "./theme-picker";

export function Nav() {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const item = (href: string, label: string) => (
    <Link href={href} aria-current={pathname.startsWith(href) ? "page" : undefined}>{label}</Link>
  );
  return (
    <header className="nav">
      <Link href="/" className="logo">
        <svg viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
          <rect x="4.5" y="4.5" width="23" height="23" rx="4" transform="rotate(45 16 16)" fill="var(--sign)" />
          <path d="M11 21v-4a3 3 0 0 1 3-3h6m-3.5-3.5L20 14l-3.5 3.5" fill="none" stroke="var(--sign-ink)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Shortly
      </Link>
      <nav aria-label="Main">
        {user && item("/links", "Links")}
        {user && item("/analytics", "Analytics")}
        {item("/scale-lab", "Scale Lab")}
        {user && <button className="text" onClick={() => void logout()}>Log out</button>}
        {user === null && item("/login", "Log in")}
        <ThemePicker />
      </nav>
    </header>
  );
}
