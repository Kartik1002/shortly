"use client";
import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { api, refreshSession, setSignedOutHandler, type User } from "@/lib/api";

interface Auth {
  /** undefined while we are still finding out. */
  user: User | null | undefined;
  setUser(user: User | null): void;
  logout(): Promise<void>;
}
const AuthContext = createContext<Auth | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>();
  useEffect(() => {
    setSignedOutHandler(() => setUser(null));
    refreshSession().then(setUser, () => setUser(null));
  }, []);
  const value = useMemo<Auth>(
    () => ({
      user,
      setUser,
      logout: async () => {
        await api.logout();
        setUser(null);
      },
    }),
    [user],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error("useAuth needs AuthProvider");
  return auth;
}

/** For convenience only. The API checks every request itself. */
export function RequireUser({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    if (user === null) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [user, router, pathname]);
  return user ? children : <p className="band quiet" role="status">Loading…</p>;
}
