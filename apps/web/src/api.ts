const TOKEN_KEY = "skillpass.token";

// sessionStorage: the token disappears when the tab closes. Fine for a demo.
export const tokenStore = {
  get: () => sessionStorage.getItem(TOKEN_KEY),
  set: (token: string) => sessionStorage.setItem(TOKEN_KEY, token),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(
    public status: number, // 0 means the server could not be reached
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = tokenStore.get();
  let res: Response;
  try {
    res = await fetch(`/api/workflow${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Cannot reach the server");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, body?.error?.code ?? "ERROR", body?.error?.message ?? res.statusText);
  }
  return body as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, data: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(data) }),
};

// Turns any error into one plain sentence for the screen.
export function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0) return "Cannot reach the server. Is it running?";
    if (err.status === 401) return "Your session has expired. Please sign in again.";
    if (err.status === 403) return "You do not have permission to see this.";
    if (err.status === 429) return "Too many requests. Please wait a moment and try again.";
    if (err.status >= 500) return "The server had a problem. Please try again.";
    return err.message;
  }
  return "Something went wrong.";
}
