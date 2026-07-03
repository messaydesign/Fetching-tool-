import dns from "node:dns/promises";
import net from "node:net";
import { normalizeUrlInput } from "./url";

const PROTECTED_HOST_PATTERNS = [
  "youtube.com",
  "youtu.be",
  "netflix.com",
  "hulu.com",
  "spotify.com",
  "music.apple.com",
  "tv.apple.com",
  "primevideo.com",
  "disneyplus.com",
  "max.com",
  "hbomax.com",
  "peacocktv.com",
  "paramountplus.com",
  "vimeo.com"
];

const SIGNED_QUERY_KEYS = [
  "signature",
  "sig",
  "token",
  "expires",
  "expires_at",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-expires",
  "policy",
  "key-pair-id"
];

export const SCAN_TIMEOUT_MS = 15000;
export const FETCH_TIMEOUT_MS = 10000;
export const MAX_SCAN_BYTES = 100 * 1024 * 1024;
export const MAX_HTML_BYTES = MAX_SCAN_BYTES;
export const MAX_CSS_BYTES = MAX_SCAN_BYTES;
export const MAX_DOWNLOAD_BYTES = 250 * 1024 * 1024;
export const MAX_ASSETS_PER_SCAN = 300;

export function parseHttpUrl(value: string): URL {
  const normalized = normalizeUrlInput(value);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error("Enter a valid URL, such as https://example.com/media-page.");
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Only http and https URLs are supported.");
  }

  parsed.hash = "";
  return parsed;
}


export function isProtectedPlatform(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  return PROTECTED_HOST_PATTERNS.some((pattern) => host === pattern || host.endsWith(`.${pattern}`));
}

export function hasSignedAccessMarkers(url: URL): boolean {
  const keys = Array.from(url.searchParams.keys()).map((key) => key.toLowerCase());
  return keys.some((key) => SIGNED_QUERY_KEYS.includes(key));
}

export async function assertPublicHttpUrl(url: URL): Promise<void> {
  if (isProtectedPlatform(url)) {
    throw new Error("Protected or private streaming platforms are not supported.");
  }

  const records = await dns.lookup(url.hostname, { all: true, verbatim: true });
  if (!records.length) {
    throw new Error("Could not resolve that host.");
  }

  for (const record of records) {
    if (isPrivateAddress(record.address)) {
      throw new Error("Localhost and private network addresses are blocked.");
    }
  }
}

export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const parts = address.split(".").map(Number);
    const [a, b] = parts;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      a === 0 ||
      a >= 224
    );
  }

  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    return (
      normalized === "::1" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe80") ||
      normalized === "::" ||
      normalized.startsWith("ff")
    );
  }

  return true;
}

export async function safeFetch(
  url: URL,
  options: RequestInit & { maxBytes?: number } = {}
): Promise<{ response: Response; buffer: Buffer }> {
  await assertPublicHttpUrl(url);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      redirect: "follow",
      ...options,
      headers: {
        "user-agent": "PermissionMediaDownloader/0.1 (+safe public media discovery)",
        accept: "*/*",
        ...options.headers
      },
      signal: controller.signal
    });

    const finalUrl = new URL(response.url);
    await assertPublicHttpUrl(finalUrl);

    const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
    const reader = response.body?.getReader();
    if (!reader) return { response, buffer: Buffer.alloc(0) };

    const chunks: Uint8Array[] = [];
    let total = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error(`Response exceeded the ${formatBytes(maxBytes)} safety limit for scanning.`);
      }
      chunks.push(value);
    }

    return { response, buffer: Buffer.concat(chunks) };
  } finally {
    clearTimeout(timeout);
  }
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

export async function isAllowedByRobots(target: URL): Promise<boolean> {
  const robotsUrl = new URL("/robots.txt", target.origin);
  try {
    const { response, buffer } = await safeFetch(robotsUrl, { maxBytes: 256 * 1024 });
    if (!response.ok) return true;

    const rules = parseRobots(buffer.toString("utf8"));
    const path = `${target.pathname}${target.search}`;
    return isPathAllowed(path, rules);
  } catch {
    return true;
  }
}

function parseRobots(body: string): string[] {
  const disallow: string[] = [];
  let applies = false;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line) continue;
    const [rawKey, ...rest] = line.split(":");
    const key = rawKey.trim().toLowerCase();
    const value = rest.join(":").trim();

    if (key === "user-agent") {
      applies = value === "*";
      continue;
    }

    if (applies && key === "disallow" && value) {
      disallow.push(value);
    }
  }

  return disallow;
}

function isPathAllowed(path: string, disallow: string[]): boolean {
  return !disallow.some((rule) => rule === "/" || path.startsWith(rule));
}

export function safeFileName(input: string, fallback: string): string {
  const clean = input
    .replace(/[?#].*$/, "")
    .split("/")
    .filter(Boolean)
    .pop()
    ?.replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return clean || fallback;
}
