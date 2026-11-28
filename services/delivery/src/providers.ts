import { config } from "./config";

export type Channel = "WHATSAPP" | "SMS";
export type OutcomeKind = "DELIVERED" | "ACCEPTED" | "TRANSIENT" | "TIMEOUT" | "PERMANENT";
export interface Outcome {
  kind: OutcomeKind;
  detail?: string;
}
export interface OutgoingMessage {
  to: string;
  text: string;
  key: string; // idempotency key: the provider returns the same message for the same key
  callbackUrl: string;
}
export interface Providers {
  send(channel: Channel, m: OutgoingMessage): Promise<Outcome>;
  status(channel: Channel, key: string): Promise<Outcome | null>;
}

export function httpProviders(o: { whatsappUrl?: string; smsUrl?: string; timeoutMs?: number } = {}): Providers {
  const timeoutMs = o.timeoutMs ?? config.providerTimeoutMs;
  const base = (c: Channel) => (c === "WHATSAPP" ? (o.whatsappUrl ?? config.whatsappUrl) : (o.smsUrl ?? config.smsUrl));
  return {
    async send(channel, m) {
      try {
        const res = await fetch(`${base(channel)}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ to: m.to, text: m.text, idempotencyKey: m.key, callbackUrl: m.callbackUrl }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.ok) {
          const b = (await res.json().catch(() => ({}))) as { status?: string };
          return b.status === "DELIVERED" ? { kind: "DELIVERED" } : { kind: "ACCEPTED" };
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return { kind: "PERMANENT", detail: `HTTP ${res.status}` };
        return { kind: "TRANSIENT", detail: `HTTP ${res.status}` };
      } catch (e) {
        const name = (e as Error).name;
        if (name === "TimeoutError" || name === "AbortError") return { kind: "TIMEOUT", detail: "no reply in time" };
        return { kind: "TRANSIENT", detail: "connection failed" };
      }
    },
    // Ask the provider what happened to a message we may or may not have sent. null = unknown.
    async status(channel, key) {
      try {
        const res = await fetch(`${base(channel)}/messages/status/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return null;
        const b = (await res.json()) as { status?: string };
        if (b.status === "DELIVERED") return { kind: "DELIVERED" };
        if (b.status === "ACCEPTED") return { kind: "ACCEPTED" };
        return null;
      } catch {
        return null;
      }
    },
  };
}
