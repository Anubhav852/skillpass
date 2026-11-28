import Redis from "ioredis";
import { prisma } from "./db";

export interface Counter {
  incr(key: string, windowSec: number, by: number): Promise<number>;
}
export interface KV {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec: number): Promise<void>;
  del(keys: string[]): Promise<void>;
}

// Fails fast when Redis is down (no offline queue), so callers fall back to Postgres at once.
export function makeRedis(url: string): Redis | null {
  if (!url) return null;
  const r = new Redis(url, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 500,
    retryStrategy: (n) => Math.min(n * 200, 2000),
  });
  r.on("error", () => {});
  return r;
}

const windowOf = (sec: number) => Math.floor(Date.now() / (sec * 1000));

export class RedisCounter implements Counter {
  constructor(private r: Redis) {}
  async incr(key: string, windowSec: number, by: number): Promise<number> {
    const k = `rl:${key}:${windowOf(windowSec)}`;
    const n = await this.r.incrby(k, by);
    if (n === by) await this.r.expire(k, windowSec * 2);
    return n;
  }
}

// Authoritative fallback. Old windows are cleaned up now and then.
export class PgCounter implements Counter {
  async incr(key: string, windowSec: number, by: number): Promise<number> {
    const w = BigInt(windowOf(windowSec));
    const rows = await prisma.$queryRaw<{ count: number | bigint }[]>`
      INSERT INTO rate_counters ("key", "windowStart", "count") VALUES (${key}, ${w}, ${by})
      ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = rate_counters."count" + ${by}
      RETURNING "count"`;
    if (Math.random() < 0.01) await prisma.$executeRaw`DELETE FROM rate_counters WHERE "windowStart" < ${w - 5n}`;
    return Number(rows[0].count);
  }
}

export class RedisKV implements KV {
  constructor(private r: Redis) {}
  get(key: string) {
    return this.r.get(key);
  }
  async set(key: string, value: string, ttlSec: number) {
    await this.r.set(key, value, "EX", ttlSec);
  }
  async del(keys: string[]) {
    if (keys.length) await this.r.del(...keys);
  }
}

export interface HitResult {
  allowed: boolean;
  retryAfterSec: number;
  usedFallback: boolean;
}

// Each key (a partner, or an IP address) has its own counter, so one abusive caller only uses its own budget.
export class RateLimiter {
  constructor(
    private primary: Counter | null,
    private fallback: Counter = new PgCounter(),
  ) {}

  async hit(key: string, limit: number, by = 1, windowSec = 60): Promise<HitResult> {
    let used: number;
    let usedFallback = false;
    if (this.primary) {
      try {
        used = await this.primary.incr(key, windowSec, by);
      } catch {
        usedFallback = true;
        used = await this.fallback.incr(key, windowSec, by);
      }
    } else {
      used = await this.fallback.incr(key, windowSec, by);
    }
    const retryAfterSec = Math.max(1, windowSec - (Math.floor(Date.now() / 1000) % windowSec));
    return { allowed: used <= limit, retryAfterSec, usedFallback };
  }
}

// Short-lived cache for public checks. Every failure is a plain cache miss, so Postgres answers.
export class VerifyCache {
  constructor(
    private kv: KV | null,
    private ttlSec = 30,
  ) {}
  async get(key: string): Promise<unknown | null> {
    if (!this.kv) return null;
    try {
      const v = await this.kv.get(key);
      return v ? JSON.parse(v) : null;
    } catch {
      return null;
    }
  }
  async set(key: string, value: unknown): Promise<void> {
    if (!this.kv) return;
    try {
      await this.kv.set(key, JSON.stringify(value), this.ttlSec);
    } catch {
      /* cache only */
    }
  }
  async evict(keys: string[]): Promise<void> {
    if (!this.kv) return;
    try {
      await this.kv.del(keys);
    } catch {
      /* the short TTL bounds how long a stale entry could live */
    }
  }
}
