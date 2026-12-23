import { createHmac, timingSafeEqual } from "node:crypto";

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function signSession(secret: string, expiresAtMs: number): string {
  const signature = createHmac("sha256", secret).update(String(expiresAtMs)).digest("hex");
  return `${expiresAtMs}.${signature}`;
}

export function verifySession(secret: string, value: string | undefined, nowMs: number): boolean {
  if (!value) return false;
  const [expiryText, signature] = value.split(".");
  if (!expiryText || !signature) return false;
  const expiresAt = Number(expiryText);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) return false;
  const expected = createHmac("sha256", secret).update(expiryText).digest("hex");
  return safeEqual(signature, expected);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!header) return result;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) result[name] = value;
  }
  return result;
}

type Attempt = { count: number; resetAt: number };

export class LoginLimiter {
  private attempts = new Map<string, Attempt>();

  constructor(
    private readonly limit = 5,
    private readonly windowMs = 60_000,
  ) {}

  isBlocked(ip: string, nowMs = Date.now()): boolean {
    const attempt = this.attempts.get(ip);
    if (!attempt) return false;
    if (nowMs >= attempt.resetAt) {
      this.attempts.delete(ip);
      return false;
    }
    return attempt.count >= this.limit;
  }

  recordFailure(ip: string, nowMs = Date.now()): void {
    this.prune(nowMs);
    const attempt = this.attempts.get(ip);
    if (!attempt || nowMs >= attempt.resetAt) {
      this.attempts.set(ip, { count: 1, resetAt: nowMs + this.windowMs });
      return;
    }
    attempt.count += 1;
  }

  reset(ip: string): void {
    this.attempts.delete(ip);
  }

  private prune(nowMs: number): void {
    if (this.attempts.size < 100) return;
    for (const [key, attempt] of this.attempts) {
      if (nowMs >= attempt.resetAt) this.attempts.delete(key);
    }
  }
}
