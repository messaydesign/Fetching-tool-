import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

const MEDIA_SECRET = process.env.MEDIA_SECRET || "local-dev-media-secret";
const SIGNED_URL_TTL_MS = 5 * 60 * 1000;
const WINDOW_MS = 60 * 1000;
const MAX_HITS = 40;
const BULK_UNIQUE = 60;
const BLOCK_MS = 10 * 60 * 1000;

const hits = new Map<string, number[]>();
const assets = new Map<string, { paths: Set<string>; resetAt: number }>();
const blocked = new Map<string, number>();

export function signMediaPath(assetPath: string, ttlMs = SIGNED_URL_TTL_MS) {
  const exp = Date.now() + ttlMs;
  const sig = mediaSignature(assetPath, exp);
  const sep = assetPath.includes("?") ? "&" : "?";
  return `${assetPath}${sep}exp=${exp}&sig=${sig}`;
}

export function verifySignedMediaPath(assetPath: string, exp: string | null, sig: string | null) {
  if (!exp || !sig) return false;
  const expiry = Number(exp);
  if (!Number.isFinite(expiry) || expiry < Date.now()) return false;

  const expected = mediaSignature(assetPath, expiry);
  const actual = Buffer.from(sig);
  const safeExpected = Buffer.from(expected);
  return actual.length === safeExpected.length && crypto.timingSafeEqual(actual, safeExpected);
}

export function enforceMediaProtection(request: NextRequest, assetKeys: string[]) {
  const ip = ipOf(request);
  const blockedUntil = blocked.get(ip);
  const now = Date.now();

  if (blockedUntil && blockedUntil > now) {
    return deny(429, "Temporarily blocked after bulk media activity.");
  }
  if (blockedUntil) blocked.delete(ip);

  if (!isSameOriginRequest(request)) {
    return deny(403, "Cross-site media export is not allowed.");
  }

  const recentHits = (hits.get(ip) ?? []).filter((time) => now - time < WINDOW_MS);
  recentHits.push(now);
  hits.set(ip, recentHits);
  if (recentHits.length > MAX_HITS) {
    block(ip);
    return deny(429, "Too many media export requests.");
  }

  const bucket = assets.get(ip);
  const current = bucket && bucket.resetAt > now ? bucket : { paths: new Set<string>(), resetAt: now + WINDOW_MS };
  for (const key of assetKeys) current.paths.add(key);
  assets.set(ip, current);

  if (current.paths.size > BULK_UNIQUE) {
    block(ip);
    return deny(429, "Bulk media export pattern detected.");
  }

  return null;
}

function mediaSignature(assetPath: string, exp: number) {
  return crypto.createHmac("sha256", MEDIA_SECRET).update(`${assetPath}:${exp}`).digest("hex");
}

function isSameOriginRequest(request: NextRequest) {
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const host = request.headers.get("host");
  const source = origin || referer;

  if (!source || !host) return true;

  try {
    return new URL(source).host === host;
  } catch {
    return false;
  }
}

function ipOf(request: NextRequest) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

function block(ip: string) {
  blocked.set(ip, Date.now() + BLOCK_MS);
}

function deny(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}
