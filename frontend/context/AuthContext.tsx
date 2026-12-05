"use client";

import { createContext, useContext, useEffect, useState, useCallback } from "react";

import { API_URL } from "@/lib/api-base";
const USER_STORAGE_KEY = "curriculum_user";

// Keep the same object identity when a refetch returns unchanged data so that
// pages whose effects depend on `user` do not refetch everything.
function sameUser(a: AuthUser | null, b: AuthUser | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.id === b.id
    && a.email === b.email
    && a.role === b.role
    && (a.department_id ?? null) === (b.department_id ?? null)
    && a.first_name === b.first_name
    && a.last_name === b.last_name
    && a.is_superuser === b.is_superuser;
}

// Mirror the attributes the backend used to set the cookie, otherwise some
// browsers keep the stale session cookie after logout.
function clearAccessCookie() {
  if (typeof document === "undefined" || typeof window === "undefined") return;
  const secure = window.location.protocol === "https:";
  document.cookie = `curriculum_access=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${secure ? "; Secure" : ""}`;
}

function isLoginPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === "/login";
}

export type AuthUser = {
  id: string;
  email: string;
  role: "ADMIN" | "HOD" | "FACULTY";
  department_id?: string | null;
  first_name: string;
  last_name: string;
  is_superuser?: number;
};

type AuthContextValue = {
  user: AuthUser | null;
  loading: boolean;
  logout: () => Promise<void>;
  refetch: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue>({
  user: null,
  loading: true,
  logout: async () => {},
  refetch: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchMe = useCallback(async () => {
    // Public pages (e.g. the PIN-gated external reviewer portal) must not be
    // redirected to /login when no session exists.
    if (typeof window !== "undefined" && window.location.pathname.startsWith("/public/")) {
      setLoading(false);
      return;
    }
    try {
      const token = typeof window !== "undefined" ? window.localStorage.getItem("accessToken") : null;
      
      // We always attempt to fetch me if we reach here, because even without a token,
      // the user might have an HttpOnly curriculum_access cookie that validates them.
      
      const headers: Record<string, string> = {};
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }
      const res = await fetch(`${API_URL}/auth/me/`, { credentials: "include", headers });

      if (!res.ok) {
        // Session expired or invalid - clear and redirect to login
        setUser(null);
        if (typeof window !== "undefined") {
          window.localStorage.removeItem(USER_STORAGE_KEY);
          window.localStorage.removeItem("accessToken");
          // Clear HttpOnly cookie by clearing the document.cookie record
          clearAccessCookie();
          // Redirect to login only if not already there
          if (!isLoginPath(window.location.pathname)) {
            window.location.href = "/login";
          }
        }
        return;
      }
      const data: AuthUser = await res.json();
      setUser((prev) => (sameUser(prev, data) ? prev : data));
      if (typeof window !== "undefined") {
        window.localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(data));
        // Backend already sets curriculum_access cookie; do not override it
      }
    } catch {
      setUser(null);
      if (typeof window !== "undefined") {
        window.localStorage.removeItem(USER_STORAGE_KEY);
        window.localStorage.removeItem("accessToken");
        clearAccessCookie();
        if (!isLoginPath(window.location.pathname)) {
          window.location.href = "/login";
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        const stored = window.localStorage.getItem(USER_STORAGE_KEY);
        if (stored) {
          setUser(JSON.parse(stored) as AuthUser);
        }
      } catch { /* ignore */ }
    }
    void fetchMe();
  }, [fetchMe]);

  const logout = useCallback(async () => {
    try {
      await fetch(`${API_URL}/auth/logout/`, { method: "POST", credentials: "include" });
    } catch { /* ignore */ }
    setUser(null);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(USER_STORAGE_KEY);
      window.localStorage.removeItem("accessToken");
      clearAccessCookie();
      window.location.href = "/login";
    }
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, logout, refetch: fetchMe }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
