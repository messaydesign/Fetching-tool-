import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/rate-limit";
import { scanForMedia } from "@/lib/discovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ error: "Rate limit exceeded. Try again in a minute." }, { status: 429 });
  }

  try {
    const body = (await request.json()) as { url?: string; permissionConfirmed?: boolean; useBrowser?: boolean };
    if (!body.permissionConfirmed) {
      return NextResponse.json({ error: "Confirm that you own or have permission to download this media." }, { status: 400 });
    }

    if (!body.url) {
      return NextResponse.json({ error: "A URL is required." }, { status: 400 });
    }

    const result = await scanForMedia(body.url, body.useBrowser !== false);
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Scan failed." },
      { status: 400 }
    );
  }
}
