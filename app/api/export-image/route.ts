import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { enforceMediaProtection } from "@/lib/media-protection";
import { MAX_DOWNLOAD_BYTES, parseHttpUrl, safeFetch, safeFileName } from "@/lib/safety";
import { MediaAsset } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (!checkRateLimit(`export-image:${ip}`)) {
    return NextResponse.json({ error: "Rate limit exceeded. Try again in a minute." }, { status: 429 });
  }

  try {
    const body = (await request.json()) as { asset?: MediaAsset; permissionConfirmed?: boolean };
    if (!body.permissionConfirmed) {
      return NextResponse.json({ error: "Confirm that you own or have permission to download this image." }, { status: 400 });
    }

    const asset = body.asset;
    if (!asset || asset.type !== "image" || asset.status !== "permitted") {
      return NextResponse.json({ error: "Select a permitted image asset to export." }, { status: 400 });
    }

    const protectionError = enforceMediaProtection(request, [asset.url]);
    if (protectionError) return protectionError;

    const url = parseHttpUrl(asset.url);
    const { response, buffer } = await safeFetch(url, { maxBytes: MAX_DOWNLOAD_BYTES });
    if (!response.ok) {
      return NextResponse.json({ error: `Image returned HTTP ${response.status}.` }, { status: 400 });
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.startsWith("image/")) {
      return NextResponse.json({ error: "The selected asset is not an image." }, { status: 400 });
    }

    const filename = safeFileName(asset.label || url.pathname, "image");
    console.info(JSON.stringify({ event: "download.image", url: url.toString(), filename }));

    return new NextResponse(buffer as unknown as BodyInit, {
      headers: {
        "content-type": contentType,
        "content-length": String(buffer.byteLength),
        "content-disposition": `attachment; filename="${filename}"`
      }
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Image export failed." },
      { status: 400 }
    );
  }
}
