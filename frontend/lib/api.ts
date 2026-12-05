import { API_URL } from "./api-base";

function isLoginPath(pathname: string): boolean {
  return pathname.replace(/\/+$/, "") === "/login";
}

export type ApiOptions = RequestInit & { token?: string };

export async function apiFetch<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  // Only declare a JSON body when there is one; a Content-Type on GETs forces
  // an extra CORS preflight on every request.
  if (options.body !== undefined && options.body !== null && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  
  // Auto-resolve token from local storage if not explicitly provided
  const resolvedToken = options.token || (typeof window !== "undefined" ? window.localStorage.getItem("accessToken") : undefined);
  if (resolvedToken) {
    headers.set("Authorization", `Bearer ${resolvedToken}`);
  }
  
  const response = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    ...options,
    headers,
    cache: "no-store"
  });
  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined") {
      window.localStorage.removeItem("accessToken");
      const isSecure = window.location.protocol === "https:";
      document.cookie = `curriculum_access=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax${isSecure ? "; Secure" : ""}`;
      if (!isLoginPath(window.location.pathname)) {
        window.location.href = "/login";
      }
    }
    throw new Error(await response.text());
  }
  
  if (response.status === 204) {
    return {} as T;
  }
  
  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

