import archiver from "archiver";
import { NextRequest, NextResponse } from "next/server";
import { PassThrough } from "node:stream";
import { checkRateLimit } from "@/lib/rate-limit";
import { MAX_DOWNLOAD_BYTES, parseHttpUrl, safeFetch, safeFileName } from "@/lib/safety";
import { MediaAsset } from "@/lib/types";
import { enforceMediaProtection } from "@/lib/media-protection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (!checkRateLimit(`download:${ip}`)) {
    return NextResponse.json({ error: "Rate limit exceeded. Try again in a minute." }, { status: 429 });
  }

  try {
    const body = (await request.json()) as { assets?: MediaAsset[]; permissionConfirmed?: boolean };
    if (!body.permissionConfirmed) {
      return NextResponse.json({ error: "Confirm that you own or have permission to download this media." }, { status: 400 });
    }

    const assets = (body.assets ?? []).filter((asset) => asset.status === "permitted" && asset.type !== "stream");
    if (!assets.length) {
      return NextResponse.json({ error: "Select at least one permitted non-stream asset." }, { status: 400 });
    }

    const protectionError = enforceMediaProtection(request, assets.map((asset) => asset.url));
    if (protectionError) return protectionError;

    const archive = archiver("zip", { zlib: { level: 9 } });
    const output = new PassThrough();
    archive.pipe(output);

    void (async () => {
      try {
        const usedNames = new Set<string>();
        for (const [index, asset] of assets.entries()) {
          const url = parseHttpUrl(asset.url);
          const { response, buffer } = await safeFetch(url, { maxBytes: MAX_DOWNLOAD_BYTES });
          if (!response.ok) continue;

          const contentType = response.headers.get("content-type") ?? "";
          if (!isAllowedDownloadType(contentType, asset.type)) continue;

          const baseName = safeFileName(url.pathname, `asset-${index + 1}`);
          const name = uniqueName(baseName, usedNames);
          archive.append(buffer, { name });
        }
        await archive.finalize();
      } catch (error) {
        archive.emit("error", error as Error);
      }
    })();

    console.info(JSON.stringify({ event: "download.zip", count: assets.length }));

    return new NextResponse(output as unknown as BodyInit, {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="permitted-media-assets.zip"`
      }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Download failed." },
      { status: 400 }
    );
  }
}

function isAllowedDownloadType(contentType: string, type: MediaAsset["type"]): boolean {
  if (!contentType) return true;
  if (type === "image") return contentType.startsWith("image/");
  if (type === "video") return contentType.startsWith("video/");
  if (type === "audio") return contentType.startsWith("audio/");
  if (type === "document") {
    return (
      contentType.includes("pdf") ||
      contentType.includes("document") ||
      contentType.includes("spreadsheet") ||
      contentType.includes("presentation") ||
      contentType.startsWith("text/")
    );
  }
  return false;
}

function uniqueName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }

  const dot = name.lastIndexOf(".");
  const stem = dot > -1 ? name.slice(0, dot) : name;
  const ext = dot > -1 ? name.slice(dot) : "";
  let counter = 2;
  while (used.has(`${stem}-${counter}${ext}`)) counter += 1;
  const next = `${stem}-${counter}${ext}`;
  used.add(next);
  return next;
}
