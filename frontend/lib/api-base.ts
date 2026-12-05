export const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "/api").replace(/\/+$/, "");
export const API_ORIGIN = API_URL === "/api" ? "" : API_URL.replace(/\/api$/, "");

export function resolveWorkerAsset(value?: string | null): string | undefined {
  if (!value) return undefined;
  return value.startsWith("/api/") ? `${API_ORIGIN}${value}` : value;
}
