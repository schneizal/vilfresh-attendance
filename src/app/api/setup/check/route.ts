import { NextResponse } from "next/server";

const RATE_LIMIT_MAP = new Map<string, number[]>();
const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS = 10;

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (RATE_LIMIT_MAP.get(ip) ?? []).filter(
    (ts) => now - ts < WINDOW_MS
  );
  if (recent.length >= MAX_REQUESTS) {
    RATE_LIMIT_MAP.set(ip, recent);
    return true;
  }
  recent.push(now);
  RATE_LIMIT_MAP.set(ip, recent);
  if (RATE_LIMIT_MAP.size > 200) {
    const firstKey = RATE_LIMIT_MAP.keys().next().value;
    if (firstKey) RATE_LIMIT_MAP.delete(firstKey);
  }
  return false;
}

export async function POST(request: Request) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown";

  if (isRateLimited(ip)) {
    return NextResponse.json(
      {
        allowed: false,
        locked: true,
        error: "Too many verification attempts. Please wait 15 minutes.",
      },
      { status: 429 }
    );
  }

  const lockedEmail = (process.env.INITIAL_OWNER_EMAIL || "")
    .trim()
    .toLowerCase();
  if (!lockedEmail) {
    return NextResponse.json({ allowed: true, locked: false });
  }

  try {
    const body = (await request.json()) as { email?: string };
    const candidate = (body.email || "").trim().toLowerCase();
    if (!candidate || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate)) {
      return NextResponse.json(
        { allowed: false, locked: true, error: "A valid email is required." },
        { status: 400 }
      );
    }
    if (isRateLimited(`email:${candidate}`)) {
      return NextResponse.json(
        {
          allowed: false,
          locked: true,
          error: "Too many verification attempts for this email. Please wait 15 minutes.",
        },
        { status: 429 }
      );
    }
    if (candidate !== lockedEmail) {
      return NextResponse.json(
        {
          allowed: false,
          locked: true,
          error:
            "Owner setup is locked to the authorized VilFresh Owner email configured on this server.",
        },
        { status: 403 }
      );
    }
    return NextResponse.json({ allowed: true, locked: true });
  } catch {
    return NextResponse.json(
      { allowed: false, locked: true, error: "Invalid JSON payload." },
      { status: 400 }
    );
  }
}
