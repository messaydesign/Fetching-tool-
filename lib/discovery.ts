import crypto from "node:crypto";
import * as cheerio from "cheerio";
import PQueue from "p-queue";
import {
  FETCH_TIMEOUT_MS,
  MAX_ASSETS_PER_SCAN,
  MAX_CSS_BYTES,
  MAX_SCAN_BYTES,
  SCAN_TIMEOUT_MS,
  assertPublicHttpUrl,
  hasSignedAccessMarkers,
  isAllowedByRobots,
  isProtectedPlatform,
  parseHttpUrl,
  safeFetch
} from "./safety";
import { BlockedItem, DesignTokenItem, MediaAsset, PageDesignProfile, ScanResult } from "./types";

type Candidate = {
  url: URL;
  discoveredBy: string;
  hintedType?: MediaAsset["type"];
  label?: string;
  width?: number;
  height?: number;
};

type ScanByteBudget = {
  remaining: number;
};

const IMAGE_EXT = new Set(["jpg", "jpeg", "png", "gif", "webp", "avif", "svg", "bmp"]);
const VIDEO_EXT = new Set(["mp4", "webm", "mov", "m4v", "ogv"]);
const AUDIO_EXT = new Set(["mp3", "wav", "ogg", "m4a", "aac", "flac", "opus"]);
const DOCUMENT_EXT = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "txt"]);
const STREAM_EXT = new Set(["m3u8", "mpd"]);
const MIN_IMAGE_DIMENSION_PX = 600;
const MAX_IMAGE_DIMENSION_PROBE_BYTES = 5 * 1024 * 1024;

const MEDIA_ATTRS = [
  "src",
  "href",
  "poster",
  "content",
  "srcset",
  "data-src",
  "data-lazy-src",
  "data-original",
  "data-srcset"
];
const JSON_MEDIA_KEYS = new Set([
  "image",
  "images",
  "thumbnail",
  "thumbnailurl",
  "contenturl",
  "embedurl",
  "url",
  "videourl",
  "audiourl",
  "encoding",
  "associatedmedia"
]);

export async function scanForMedia(inputUrl: string, useBrowser = true): Promise<ScanResult> {
  const target = parseHttpUrl(inputUrl);
  await assertPublicHttpUrl(target);

  const warnings: string[] = [];
  const blocked: BlockedItem[] = [];
  const scanBudget: ScanByteBudget = { remaining: MAX_SCAN_BYTES };

  if (!(await isAllowedByRobots(target))) {
    throw new Error("The site robots.txt disallows scanning this URL.");
  }

  const { response, buffer } = await safeFetch(target, { maxBytes: scanBudget.remaining });
  consumeScanBudget(scanBudget, buffer.length);
  if (!response.ok) {
    throw new Error(`The page returned HTTP ${response.status}.`);
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/html")) {
    throw new Error("The URL does not appear to be an HTML page.");
  }

  const html = buffer.toString("utf8");
  const candidates = new Map<string, Candidate>();
  collectHtmlCandidates(html, target, candidates);
  await collectCssCandidates(html, target, candidates, blocked, scanBudget);
  const design = await collectPageDesignProfile(html, target, blocked, scanBudget);

  if (useBrowser) {
    try {
      const browserCandidates = await collectBrowserCandidates(target);
      for (const candidate of browserCandidates) addCandidate(candidates, candidate);
    } catch (error) {
      warnings.push(`JavaScript-rendered scan skipped: ${error instanceof Error ? error.message : "unavailable"}`);
    }
  }

  const assets = await hydrateCandidates(Array.from(candidates.values()).slice(0, MAX_ASSETS_PER_SCAN), blocked, target.toString());
  const deduped = dedupeAssets(assets);

  console.info(
    JSON.stringify({
      event: "scan.complete",
      url: target.toString(),
      assets: deduped.length,
      blocked: blocked.length,
      warnings
    })
  );

  return {
    assets: deduped,
    blocked,
    warnings,
    scannedUrl: target.toString(),
    design
  };
}

async function collectPageDesignProfile(html: string, baseUrl: URL, blocked: BlockedItem[], scanBudget: ScanByteBudget): Promise<PageDesignProfile> {
  const $ = cheerio.load(html);
  const cssChunks: Array<{ source: string; text: string }> = [];

  $("[style]").each((_, node) => {
    const style = $(node).attr("style");
    if (style) cssChunks.push({ source: "inline-style", text: style });
  });

  $("style").each((index, node) => {
    const text = $(node).text();
    if (text.trim()) cssChunks.push({ source: `style:${index + 1}`, text });
  });

  const stylesheetUrls = new Set<string>();
  $("link[rel='stylesheet'][href]").each((_, node) => {
    const href = $(node).attr("href");
    const url = resolveUrl(href, baseUrl);
    if (url) stylesheetUrls.add(url.toString());
  });

  const queue = new PQueue({ concurrency: 3, timeout: FETCH_TIMEOUT_MS });
  await Promise.all(
    Array.from(stylesheetUrls).map((href) =>
      queue.add(async () => {
        const cssUrl = new URL(href);
        try {
          const { response, buffer } = await safeFetch(cssUrl, { maxBytes: remainingScanBytes(scanBudget) });
          consumeScanBudget(scanBudget, buffer.length);
          if (!response.ok) return;
          cssChunks.push({ source: cssUrl.toString(), text: buffer.toString("utf8") });
        } catch (error) {
          blocked.push({
            url: href,
            reason: error instanceof Error ? error.message : "Could not inspect stylesheet design tokens.",
            discoveredBy: "design-stylesheet"
          });
        }
      })
    )
  );

  const css = cssChunks.map((chunk) => chunk.text).join("\n");

  return {
    sourceUrl: baseUrl.toString(),
    colors: extractDesignColors(css),
    typography: extractTypography(css),
    spacing: extractSpacingTokens(css),
    grid: extractGridTokens(css),
    breakpoints: extractBreakpoints(css),
    shadows: extractShadows(css)
  };
}

function collectHtmlCandidates(html: string, baseUrl: URL, candidates: Map<string, Candidate>) {
  const $ = cheerio.load(html);

  $("img, video, audio, source, picture source, a").each((_, node) => {
    const tag = node.tagName.toLowerCase();
    const hintedType = tag === "img" || tag === "picture" ? "image" : tag === "audio" ? "audio" : tag === "video" || tag === "source" ? "video" : undefined;

    for (const attr of MEDIA_ATTRS) {
      const value = $(node).attr(attr);
      for (const url of extractUrlsFromValue(value, baseUrl)) {
        if (tag === "a" && !inferTypeFromUrl(url)) continue;
        addCandidate(candidates, {
          url,
          discoveredBy: `html:${tag}`,
          hintedType,
          width: parseHtmlDimension($(node).attr("width")),
          height: parseHtmlDimension($(node).attr("height"))
        });
      }
    }
  });

  $("meta[property^='og:'], meta[name^='twitter:']").each((_, node) => {
    const key = ($(node).attr("property") ?? $(node).attr("name") ?? "").toLowerCase();
    const content = $(node).attr("content");
    const hintedType = key.includes("image") ? "image" : key.includes("audio") ? "audio" : key.includes("video") ? "video" : undefined;
    for (const url of extractUrlsFromValue(content, baseUrl)) {
      addCandidate(candidates, { url, discoveredBy: "metadata", hintedType });
    }
  });

  $("[style]").each((_, node) => {
    const style = $(node).attr("style");
    for (const url of extractCssUrls(style ?? "", baseUrl)) {
      addCandidate(candidates, { url, discoveredBy: "inline-css", hintedType: "image" });
    }
  });

  $("use").each((_, node) => {
    const href = $(node).attr("href") ?? $(node).attr("xlink:href");
    const svgPath = href?.split("#")[0];
    if (svgPath && /\.svg(\?|#|$)/i.test(svgPath)) {
      const url = resolveUrl(svgPath, baseUrl);
      if (url) addCandidate(candidates, { url, discoveredBy: "svg-use", hintedType: "image" });
    }
  });

  $("script[type='application/ld+json']").each((_, node) => {
    const raw = $(node).text();
    try {
      const json = JSON.parse(raw);
      collectJsonCandidates(json, baseUrl, candidates);
    } catch {
      // Invalid embedded JSON-LD is common enough to ignore.
    }
  });
}

async function collectCssCandidates(
  html: string,
  baseUrl: URL,
  candidates: Map<string, Candidate>,
  blocked: BlockedItem[],
  scanBudget: ScanByteBudget
) {
  const $ = cheerio.load(html);
  const stylesheetUrls = new Set<string>();

  $("link[rel='stylesheet'][href]").each((_, node) => {
    const href = $(node).attr("href");
    const url = resolveUrl(href, baseUrl);
    if (url) stylesheetUrls.add(url.toString());
  });

  const queue = new PQueue({ concurrency: 3, timeout: FETCH_TIMEOUT_MS });
  await Promise.all(
    Array.from(stylesheetUrls).map((href) =>
      queue.add(async () => {
        const cssUrl = new URL(href);
        try {
          const { response, buffer } = await safeFetch(cssUrl, { maxBytes: remainingScanBytes(scanBudget) });
          consumeScanBudget(scanBudget, buffer.length);
          if (!response.ok) return;
          const text = buffer.toString("utf8");
          for (const url of extractCssUrls(text, cssUrl)) {
            addCandidate(candidates, { url, discoveredBy: "stylesheet", hintedType: "image" });
          }
        } catch (error) {
          blocked.push({
            url: href,
            reason: error instanceof Error ? error.message : "Could not scan stylesheet.",
            discoveredBy: "stylesheet"
          });
        }
      })
    )
  );
}

async function collectBrowserCandidates(baseUrl: URL): Promise<Candidate[]> {
  const timeout = new Promise<Candidate[]>((_, reject) =>
    setTimeout(() => reject(new Error("browser scan timed out")), SCAN_TIMEOUT_MS)
  );

  return Promise.race([runBrowserScan(baseUrl), timeout]);
}

async function runBrowserScan(baseUrl: URL): Promise<Candidate[]> {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    userAgent: "PermissionMediaDownloader/0.1 (+safe public media discovery)"
  });
  const candidates: Candidate[] = [];

  try {
    page.on("request", (request) => {
      const url = resolveUrl(request.url(), baseUrl);
      if (!url || isProtectedPlatform(url) || hasSignedAccessMarkers(url)) return;
      const resourceType = request.resourceType();
      if (["image", "media", "font"].includes(resourceType) || inferTypeFromUrl(url)) {
        candidates.push({ url, discoveredBy: `browser:${resourceType}`, hintedType: inferTypeFromUrl(url) });
      }
    });

    await page.goto(baseUrl.toString(), { waitUntil: "networkidle", timeout: SCAN_TIMEOUT_MS });
    await autoScrollPage(page);
    const visibleUrls = await page.evaluate(() => {
      const urls: string[] = [];
      document.querySelectorAll("img, video, audio, source, a").forEach((node) => {
        for (const attr of ["src", "href", "poster", "currentSrc", "data-src", "data-lazy-src", "data-original", "srcset", "data-srcset"]) {
          const value = (node as HTMLElement).getAttribute(attr) || (node as HTMLMediaElement).currentSrc;
          if (value) urls.push(value);
        }
      });

      document.querySelectorAll("use").forEach((node) => {
        const href = node.getAttribute("href") || node.getAttribute("xlink:href");
        if (href && href.includes(".svg")) urls.push(href.split("#")[0]);
      });

      document.querySelectorAll<HTMLElement>("*").forEach((node) => {
        const style = getComputedStyle(node);
        for (const prop of ["backgroundImage", "borderImageSource", "listStyleImage"]) {
          const value = style.getPropertyValue(prop);
          if (value && value !== "none") urls.push(value);
        }
      });

      return urls;
    });

    for (const value of visibleUrls) {
      for (const url of extractUrlsFromValue(value, baseUrl)) {
        if (!isProtectedPlatform(url) && !hasSignedAccessMarkers(url)) {
          candidates.push({ url, discoveredBy: "browser:visible", hintedType: inferTypeFromUrl(url) });
        }
      }
    }
  } finally {
    await browser.close();
  }

  return candidates;
}

async function autoScrollPage(page: import("playwright").Page) {
  await page.evaluate(async () => {
    const start = window.scrollY;
    let y = 0;
    const step = Math.max(window.innerHeight, 400);
    const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

    while (y < document.body.scrollHeight) {
      window.scrollTo(0, y);
      y += step;
      await pause(200);
    }

    window.scrollTo(0, document.body.scrollHeight);
    await pause(500);
    window.scrollTo(0, start);
  });
}

async function hydrateCandidates(candidates: Candidate[], blocked: BlockedItem[], sourcePage: string): Promise<MediaAsset[]> {
  const queue = new PQueue({ concurrency: 5, timeout: FETCH_TIMEOUT_MS });
  const results = await Promise.all(
    candidates.map((candidate) =>
      queue.add<MediaAsset | null>(async () => {
        const classification = classifyCandidate(candidate);
        if (classification.skipped) return null;
        if (classification.blocked) {
          blocked.push({
            url: candidate.url.toString(),
            reason: classification.reason,
            discoveredBy: candidate.discoveredBy
          });
          return null;
        }

        let mimeType: string | undefined;
        let size: number | undefined;
        let reason: string | undefined;
        let status: MediaAsset["status"] = "permitted";

        try {
          const head = await fetch(candidate.url, {
            method: "HEAD",
            redirect: "follow",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: { "user-agent": "PermissionMediaDownloader/0.1" }
          });
          mimeType = head.headers.get("content-type") ?? undefined;
          const length = head.headers.get("content-length");
          size = length ? Number(length) : undefined;
        } catch {
          // Some static hosts reject HEAD. Downloads re-check content type and size.
        }

        if (classification.type === "stream") {
          const manifestCheck = await checkManifest(candidate.url);
          if (!manifestCheck.allowed) {
            blocked.push({
              url: candidate.url.toString(),
              reason: manifestCheck.reason,
              discoveredBy: candidate.discoveredBy
            });
            return null;
          }
          status = "warning";
          reason = "Public unencrypted stream manifest. Download only when the source permits it.";
        }

        const typeFromHeader = mimeType ? typeFromMime(mimeType) : undefined;
        if (mimeType && !typeFromHeader) {
          return null;
        }

        if (mimeType && typeFromHeader && typeFromHeader !== classification.type && !isCompatibleType(classification.type, typeFromHeader)) {
          return null;
        }

        const type = typeFromHeader ?? classification.type;
        let dimensions = type === "image" ? knownCandidateDimensions(candidate) : undefined;
        if (type === "image" && !dimensions) {
          dimensions = await probeImageDimensions(candidate.url, mimeType);
        }

        if (type === "image") {
          if (!dimensions) return null;
          if (dimensions.width <= MIN_IMAGE_DIMENSION_PX || dimensions.height <= MIN_IMAGE_DIMENSION_PX) return null;
        }

        const asset: MediaAsset = {
          id: assetId(candidate.url.toString()),
          url: candidate.url.toString(),
          sourcePage,
          type,
          label: candidate.label ?? fileLabel(candidate.url),
          mimeType,
          size: Number.isFinite(size) ? size : undefined,
          width: dimensions?.width,
          height: dimensions?.height,
          extension: extensionFromUrl(candidate.url),
          status,
          reason,
          discoveredBy: [candidate.discoveredBy],
          previewable: type === "image" || type === "audio" || type === "video"
        };

        return asset;
      })
    )
  );

  return results.filter((asset): asset is MediaAsset => asset !== null && asset !== undefined);
}

function classifyCandidate(
  candidate: Candidate
): { type: MediaAsset["type"]; blocked?: false; skipped?: false } | { blocked: true; reason: string; skipped?: false } | { skipped: true; blocked?: false } {
  if (isProtectedPlatform(candidate.url)) {
    return { blocked: true, reason: "Protected or restricted platform." };
  }

  if (hasSignedAccessMarkers(candidate.url)) {
    return { blocked: true, reason: "Signed, tokenized, or expiring URLs are not downloaded." };
  }

  const type = inferTypeFromUrl(candidate.url) ?? candidate.hintedType;
  if (!type) {
    return { skipped: true };
  }

  return { type };
}

async function checkManifest(url: URL): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  try {
    const { buffer } = await safeFetch(url, { maxBytes: 1024 * 1024 });
    const manifest = buffer.toString("utf8").toLowerCase();
    if (url.pathname.toLowerCase().endsWith(".m3u8")) {
      if (manifest.includes("#ext-x-key") || manifest.includes("#ext-x-session-key")) {
        return { allowed: false, reason: "Encrypted HLS manifest detected." };
      }
    }

    if (url.pathname.toLowerCase().endsWith(".mpd")) {
      if (manifest.includes("contentprotection") || manifest.includes("cenc:") || manifest.includes("widevine") || manifest.includes("playready")) {
        return { allowed: false, reason: "Protected DASH manifest detected." };
      }
    }

    return { allowed: true };
  } catch (error) {
    return { allowed: false, reason: error instanceof Error ? error.message : "Could not inspect stream manifest." };
  }
}

function collectJsonCandidates(value: unknown, baseUrl: URL, candidates: Map<string, Candidate>, currentKey = "") {
  if (typeof value === "string") {
    if (JSON_MEDIA_KEYS.has(currentKey.toLowerCase())) {
      for (const url of extractUrlsFromValue(value, baseUrl)) {
        addCandidate(candidates, { url, discoveredBy: "json-ld", hintedType: inferTypeFromJsonKey(currentKey) });
      }
    }
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectJsonCandidates(item, baseUrl, candidates, currentKey));
    return;
  }

  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      collectJsonCandidates(child, baseUrl, candidates, key);
    }
  }
}

function consumeScanBudget(scanBudget: ScanByteBudget, bytes: number) {
  scanBudget.remaining -= bytes;
  if (scanBudget.remaining < 0) {
    throw new Error("Scan exceeded the 100 MB total safety limit.");
  }
}

function remainingScanBytes(scanBudget: ScanByteBudget): number {
  if (scanBudget.remaining <= 0) {
    throw new Error("Scan exceeded the 100 MB total safety limit.");
  }
  return Math.min(MAX_CSS_BYTES, scanBudget.remaining);
}

function extractDesignColors(css: string): DesignTokenItem[] {
  const values = collectMatches(css, /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/g);
  return rankedItems(values, "color", 24);
}

function extractTypography(css: string): DesignTokenItem[] {
  const families = collectDeclarationValues(css, "font-family").slice(0, 8).map((item, index) => ({
    ...item,
    name: `typography.fontFamily.${index + 1}`
  }));
  const sizes = collectDeclarationValues(css, "font-size").slice(0, 10).map((item, index) => ({
    ...item,
    name: `typography.fontSize.${index + 1}`
  }));
  const weights = collectDeclarationValues(css, "font-weight").slice(0, 8).map((item, index) => ({
    ...item,
    name: `typography.fontWeight.${index + 1}`
  }));
  const lineHeights = collectDeclarationValues(css, "line-height").slice(0, 8).map((item, index) => ({
    ...item,
    name: `typography.lineHeight.${index + 1}`
  }));

  return [...families, ...sizes, ...weights, ...lineHeights].slice(0, 28);
}

function extractGridTokens(css: string): DesignTokenItem[] {
  const displayGrid = collectDeclarationValues(css, "display").filter((item) => /\b(grid|inline-grid|flex|inline-flex)\b/i.test(item.value));
  const gaps = [
    ...collectDeclarationValues(css, "gap"),
    ...collectDeclarationValues(css, "column-gap"),
    ...collectDeclarationValues(css, "row-gap")
  ];
  const templates = [
    ...collectDeclarationValues(css, "grid-template-columns"),
    ...collectDeclarationValues(css, "grid-template-rows")
  ];
  const widths = [
    ...collectDeclarationValues(css, "max-width"),
    ...collectDeclarationValues(css, "min-width")
  ].filter((item) => /px|rem|em|vw|%|ch/i.test(item.value));

  return [
    ...displayGrid.slice(0, 8).map((item, index) => ({ ...item, name: `layout.display.${index + 1}` })),
    ...gaps.slice(0, 10).map((item, index) => ({ ...item, name: `layout.gap.${index + 1}` })),
    ...templates.slice(0, 8).map((item, index) => ({ ...item, name: `layout.gridTemplate.${index + 1}` })),
    ...widths.slice(0, 8).map((item, index) => ({ ...item, name: `layout.width.${index + 1}` }))
  ].slice(0, 28);
}

function extractSpacingTokens(css: string): DesignTokenItem[] {
  const spacingValues = [
    ...collectDeclarationValues(css, "margin"),
    ...collectDeclarationValues(css, "margin-top"),
    ...collectDeclarationValues(css, "margin-right"),
    ...collectDeclarationValues(css, "margin-bottom"),
    ...collectDeclarationValues(css, "margin-left"),
    ...collectDeclarationValues(css, "padding"),
    ...collectDeclarationValues(css, "padding-top"),
    ...collectDeclarationValues(css, "padding-right"),
    ...collectDeclarationValues(css, "padding-bottom"),
    ...collectDeclarationValues(css, "padding-left"),
    ...collectDeclarationValues(css, "gap"),
    ...collectDeclarationValues(css, "column-gap"),
    ...collectDeclarationValues(css, "row-gap")
  ]
    .flatMap((item) => splitSpacingValue(item.value).map((value) => ({ ...item, value })))
    .filter((item) => /^(?:\d|\.)[\d.]*(?:px|rem|em|%|vw|vh|ch)$|^0$/i.test(item.value));

  return rankedItems(spacingValues.map((item) => item.value), "spacing", 24);
}

function extractBreakpoints(css: string): DesignTokenItem[] {
  const queries = collectMatches(css, /@media\s+([^{]+)/gi).map((value) => value.replace(/^@media\s+/i, "").trim());
  return rankedItems(queries, "breakpoint.media", 16).map((item) => ({
    ...item,
    description: describeBreakpoint(item.value)
  }));
}

function extractShadows(css: string): DesignTokenItem[] {
  const boxShadows = collectDeclarationValues(css, "box-shadow").map((item, index) => ({
    ...item,
    name: `shadow.box.${index + 1}`
  }));
  const textShadows = collectDeclarationValues(css, "text-shadow").map((item, index) => ({
    ...item,
    name: `shadow.text.${index + 1}`
  }));
  const dropShadows = collectMatches(css, /drop-shadow\([^)]+\)/gi);
  return [...boxShadows.slice(0, 12), ...textShadows.slice(0, 6), ...rankedItems(dropShadows, "shadow.drop", 6)].slice(0, 20);
}

function collectDeclarationValues(css: string, property: string): DesignTokenItem[] {
  const escaped = property.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const regex = new RegExp(`${escaped}\\s*:\\s*([^;{}]+)`, "gi");
  const values: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(css))) {
    const value = cleanCssValue(match[1]);
    if (value) values.push(value);
  }

  return rankedItems(values, property, 16);
}

function collectMatches(css: string, regex: RegExp): string[] {
  const values: string[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(css))) {
    values.push(cleanCssValue(match[1] ?? match[0]));
  }

  return values.filter(Boolean);
}

function rankedItems(values: string[], prefix: string, limit: number): DesignTokenItem[] {
  const counts = new Map<string, number>();
  for (const value of values) {
    const normalized = cleanCssValue(value);
    if (!normalized || normalized.includes("var(")) continue;
    counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
  }

  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value, count], index) => ({
      name: `${prefix}.${index + 1}`,
      value,
      count
    }));
}

function cleanCssValue(value: string): string {
  return value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^['"]|['"]$/g, "");
}

function splitSpacingValue(value: string): string[] {
  return cleanCssValue(value)
    .split(/\s+/)
    .map((part) => part.replace(/,$/, ""))
    .filter(Boolean);
}

function describeBreakpoint(query: string): string {
  const maxWidth = query.match(/max-width\s*:\s*([^)]+)/i)?.[1];
  const minWidth = query.match(/min-width\s*:\s*([^)]+)/i)?.[1];
  if (minWidth && maxWidth) return `Applies between ${minWidth.trim()} and ${maxWidth.trim()}.`;
  if (minWidth) return `Applies at ${minWidth.trim()} and wider.`;
  if (maxWidth) return `Applies at ${maxWidth.trim()} and narrower.`;
  return "Media query found in the scanned page CSS.";
}

function addCandidate(candidates: Map<string, Candidate>, candidate: Candidate) {
  const key = candidate.url.toString();
  const existing = candidates.get(key);
  if (existing) {
    existing.discoveredBy = `${existing.discoveredBy}, ${candidate.discoveredBy}`;
    existing.hintedType ??= candidate.hintedType;
    existing.width ??= candidate.width;
    existing.height ??= candidate.height;
    return;
  }
  candidates.set(key, candidate);
}

function extractUrlsFromValue(value: string | undefined, baseUrl: URL): URL[] {
  if (!value) return [];
  if (value.includes("url(")) return extractCssUrls(value, baseUrl);

  return value
    .split(",")
    .flatMap((part) => part.trim().split(/\s+/).slice(0, 1))
    .map((part) => resolveUrl(part, baseUrl))
    .filter((url): url is URL => Boolean(url));
}

function extractCssUrls(css: string, baseUrl: URL): URL[] {
  const urls: URL[] = [];
  const regex = /url\((['"]?)(.*?)\1\)/gi;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(css))) {
    const raw = match[2].trim();
    if (!raw || raw.startsWith("data:")) continue;
    const url = resolveUrl(raw, baseUrl);
    if (url) urls.push(url);
  }

  return urls;
}

function resolveUrl(value: string | undefined, baseUrl: URL): URL | null {
  if (!value || value.startsWith("data:") || value.startsWith("blob:") || value.startsWith("javascript:")) return null;
  try {
    const url = new URL(value, baseUrl);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

function inferTypeFromUrl(url: URL): MediaAsset["type"] | undefined {
  const ext = extensionFromUrl(url);
  if (!ext) return undefined;
  if (IMAGE_EXT.has(ext)) return "image";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (DOCUMENT_EXT.has(ext)) return "document";
  if (STREAM_EXT.has(ext)) return "stream";
}

function inferTypeFromJsonKey(key: string): MediaAsset["type"] | undefined {
  const normalized = key.toLowerCase();
  if (normalized.includes("image") || normalized.includes("thumbnail")) return "image";
  if (normalized.includes("video")) return "video";
  if (normalized.includes("audio")) return "audio";
  return undefined;
}

function typeFromMime(mime: string): MediaAsset["type"] | undefined {
  const normalized = mime.toLowerCase().split(";")[0].trim();
  if (normalized.startsWith("image/")) return "image";
  if (normalized.startsWith("video/")) return "video";
  if (normalized.startsWith("audio/")) return "audio";
  if (normalized.includes("mpegurl") || normalized.includes("dash+xml")) return "stream";
  if (
    normalized === "application/pdf" ||
    normalized.includes("document") ||
    normalized.includes("spreadsheet") ||
    normalized.includes("presentation") ||
    normalized === "text/plain" ||
    normalized === "text/csv"
  ) {
    return "document";
  }
}

function isCompatibleType(expected: MediaAsset["type"], actual: MediaAsset["type"]): boolean {
  return expected === actual || (expected === "document" && actual !== "stream");
}

function knownCandidateDimensions(candidate: Candidate): { width: number; height: number } | undefined {
  if (!candidate.width || !candidate.height) return undefined;
  return { width: candidate.width, height: candidate.height };
}

async function probeImageDimensions(url: URL, mimeType?: string): Promise<{ width: number; height: number } | undefined> {
  try {
    const { buffer } = await safeFetch(url, { maxBytes: MAX_IMAGE_DIMENSION_PROBE_BYTES });
    return readImageDimensions(buffer, mimeType ?? typeFromExtension(url));
  } catch {
    return undefined;
  }
}

function readImageDimensions(buffer: Buffer, mimeOrExt?: string): { width: number; height: number } | undefined {
  const type = (mimeOrExt ?? "").toLowerCase();

  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }

  if (buffer.length >= 10 && (buffer.subarray(0, 3).toString("ascii") === "GIF" || type.includes("gif"))) {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }

  if (buffer.length >= 26 && buffer.subarray(0, 2).toString("ascii") === "BM") {
    return { width: Math.abs(buffer.readInt32LE(18)), height: Math.abs(buffer.readInt32LE(22)) };
  }

  if (buffer.length >= 12 && buffer.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))) {
    return readJpegDimensions(buffer);
  }

  if (buffer.length >= 30 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    return readWebpDimensions(buffer);
  }

  if (type.includes("svg") || buffer.subarray(0, 512).toString("utf8").includes("<svg")) {
    return readSvgDimensions(buffer.toString("utf8", 0, Math.min(buffer.length, 4096)));
  }
}

function readJpegDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  let offset = 2;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0xff) return undefined;
    const marker = buffer[offset + 1];
    const length = buffer.readUInt16BE(offset + 2);

    if (marker >= 0xc0 && marker <= 0xc3 && offset + 8 < buffer.length) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }

    offset += 2 + length;
  }
}

function readWebpDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  const format = buffer.subarray(12, 16).toString("ascii");
  if (format === "VP8 " && buffer.length >= 30) {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }

  if (format === "VP8L" && buffer.length >= 25) {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }

  if (format === "VP8X" && buffer.length >= 30) {
    return {
      width: buffer.readUIntLE(24, 3) + 1,
      height: buffer.readUIntLE(27, 3) + 1
    };
  }
}

function readSvgDimensions(svg: string): { width: number; height: number } | undefined {
  const width = parseSvgLength(svg.match(/\bwidth=["']([^"']+)["']/i)?.[1]);
  const height = parseSvgLength(svg.match(/\bheight=["']([^"']+)["']/i)?.[1]);
  if (width && height) return { width, height };

  const viewBox = svg.match(/\bviewBox=["']\s*[-\d.]+\s+[-\d.]+\s+([-\d.]+)\s+([-\d.]+)\s*["']/i);
  if (!viewBox) return undefined;
  return { width: Math.round(Number(viewBox[1])), height: Math.round(Number(viewBox[2])) };
}

function parseSvgLength(value?: string): number | undefined {
  if (!value || value.includes("%")) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : undefined;
}

function parseHtmlDimension(value?: string): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : undefined;
}

function typeFromExtension(url: URL): string | undefined {
  const ext = extensionFromUrl(url);
  return ext ? `image/${ext}` : undefined;
}

function extensionFromUrl(url: URL): string | undefined {
  const last = url.pathname.split("/").pop() ?? "";
  const ext = last.includes(".") ? last.split(".").pop()?.toLowerCase() : undefined;
  return ext?.replace(/[^a-z0-9]/g, "");
}

function fileLabel(url: URL): string {
  return decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() ?? url.hostname);
}

function assetId(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function dedupeAssets(assets: MediaAsset[]): MediaAsset[] {
  const byUrl = new Map<string, MediaAsset>();
  for (const asset of assets) {
    const existing = byUrl.get(asset.url);
    if (existing) {
      existing.discoveredBy = Array.from(new Set([...existing.discoveredBy, ...asset.discoveredBy]));
      continue;
    }
    byUrl.set(asset.url, asset);
  }
  return Array.from(byUrl.values());
}
