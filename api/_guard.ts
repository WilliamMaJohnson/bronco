// Passcode check shared by every /api route the phone calls.
//  - Compares in constant time, so response timing doesn't leak how much of a guess was right.
//  - Locks out an internet address after 10 wrong passcodes for an hour (counted in Upstash Redis;
//    without Redis, e.g. in local dev, only the passcode itself is checked).
// When ASSISTANT_PASSCODE isn't set, routes stay open (local development).
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Redis } from '@upstash/redis';

const MAX_FAILS = 10;
const LOCK_SECONDS = 3600;

let _redis: Redis | null | undefined;
function redis(): Redis | null {
  if (_redis !== undefined) return _redis;
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN;
  _redis = url && token ? new Redis({ url, token }) : null;
  return _redis;
}

/** The caller's address as Vercel reports it. */
function clientIp(req: IncomingMessage): string {
  const fwd = req.headers['x-forwarded-for'];
  const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
  const real = req.headers['x-real-ip'];
  return first || (Array.isArray(real) ? real[0] : real) || req.socket?.remoteAddress || 'unknown';
}

const digest = (s: string) => createHash('sha256').update(s).digest();
function sameSecret(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected)); // equal-length digests, constant time
}

export type GuardResult = 'ok' | 'bad' | 'locked';

/** Checks the x-app-passcode header. Counts failures per address and locks repeat offenders out. */
export async function checkPasscode(req: IncomingMessage): Promise<GuardResult> {
  const expected = process.env.ASSISTANT_PASSCODE;
  if (!expected) return 'ok';
  const r = redis();
  const key = `auth:fail:${clientIp(req)}`;
  try {
    if (r && Number((await r.get<number>(key)) ?? 0) >= MAX_FAILS) return 'locked';
  } catch {
    /* Redis hiccup: still check the passcode */
  }
  const raw = req.headers['x-app-passcode'];
  const given = Array.isArray(raw) ? raw[0] : (raw ?? '');
  if (sameSecret(given, expected)) return 'ok';
  try {
    if (r) {
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, LOCK_SECONDS);
      if (n >= MAX_FAILS) return 'locked';
    }
  } catch {
    /* counting failed; the wrong passcode is still refused */
  }
  return 'bad';
}

/** Sends the refusal for a failed check. Returns true when the request may go on. */
export async function guard(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const result = await checkPasscode(req);
  if (result === 'ok') return true;
  res.statusCode = result === 'locked' ? 429 : 401;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (result === 'locked') res.setHeader('Retry-After', String(LOCK_SECONDS));
  res.end(JSON.stringify({ error: result === 'locked' ? 'locked' : 'passcode' }));
  return false;
}
