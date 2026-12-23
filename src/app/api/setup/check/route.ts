import { NextResponse } from "next/server";

export async function POST(request: Request) {
  const lockedEmail = (process.env.INITIAL_OWNER_EMAIL || "").trim().toLowerCase();
  if (!lockedEmail) {
    return NextResponse.json({ allowed: true, locked: false });
  }

  try {
    const body = (await request.json()) as { email?: string };
    const candidate = (body.email || "").trim().toLowerCase();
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
      { allowed: false, locked: true, error: "Invalid request." },
      { status: 400 }
    );
  }
}
