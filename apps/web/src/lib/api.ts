export interface Session {
  token: string;
  user: { id: string; role: "STATE" | "CANDIDATE"; phone: string | null };
}
export interface WfUser { id: string; name: string; role: string; districtCode?: string | null; centreCode?: string | null }
export interface WfSession { token: string; user: WfUser }

function store<T>(key: string) {
  return {
    get(): T | null {
      try { const s = sessionStorage.getItem(key); return s ? (JSON.parse(s) as T) : null; } catch { return null; }
    },
    set(v: T) { sessionStorage.setItem(key, JSON.stringify(v)); },
    clear() { sessionStorage.removeItem(key); },
  };
}
export const session = store<Session>("skillpass.session");
export const wfSession = store<WfSession>("skillpass.wfsession");

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public retryAfter: number | null = null) {
    super(message);
  }
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 401) return "Please sign in again.";
    if (e.status === 403) return "Your role is not allowed to do this.";
    if (e.status === 429) return `Throttled: too many requests. Try again in ${e.retryAfter ?? "a few"} seconds.`;
    return e.message;
  }
  return "Something went wrong.";
}

const BASES = { cert: "/api/cert", delivery: "/api/delivery", workflow: "/api/workflow", sim: "/api/sim" } as const;

export async function api<T = unknown>(
  service: keyof typeof BASES,
  path: string,
  o: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean; okStatuses?: number[]; raw?: boolean } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...o.headers };
  const isForm = typeof FormData !== "undefined" && o.body instanceof FormData;
  if (o.body !== undefined && !isForm) headers["content-type"] = "application/json";
  const s = service === "workflow" ? wfSession.get() : session.get();
  if (o.auth !== false && s) headers.authorization = `Bearer ${s.token}`;
  let res: Response;
  try {
    res = await fetch(BASES[service] + path, {
      method: o.method ?? "GET",
      headers,
      body: o.body === undefined ? undefined : isForm ? (o.body as FormData) : JSON.stringify(o.body),
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Cannot reach the server. Is it running?");
  }
  if (res.ok && o.raw) return (await res.blob()) as T;
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (res.ok || o.okStatuses?.includes(res.status)) return data as T;
  const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
  throw new ApiError(res.status, err?.code ?? "ERROR", err?.message ?? `Request failed (${res.status})`, Number(res.headers.get("retry-after")) || null);
}
