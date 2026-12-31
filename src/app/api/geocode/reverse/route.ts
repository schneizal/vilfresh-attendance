import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";

const GEOCODE_CACHE = new Map<string, { label: string; expiresAt: number }>();
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const GEOCODE_RATE_LIMIT = new Map<string, number[]>();
const RATE_WINDOW_MS = 60 * 1000; // 1 minute
const MAX_CALLS_PER_MINUTE = 30;

function isGeocodeRateLimited(callerKey: string): boolean {
  const now = Date.now();
  const recent = (GEOCODE_RATE_LIMIT.get(callerKey) ?? []).filter(
    (ts) => now - ts < RATE_WINDOW_MS
  );
  if (recent.length >= MAX_CALLS_PER_MINUTE) {
    GEOCODE_RATE_LIMIT.set(callerKey, recent);
    return true;
  }
  recent.push(now);
  GEOCODE_RATE_LIMIT.set(callerKey, recent);
  if (GEOCODE_RATE_LIMIT.size > 500) {
    const firstKey = GEOCODE_RATE_LIMIT.keys().next().value;
    if (firstKey) GEOCODE_RATE_LIMIT.delete(firstKey);
  }
  return false;
}

export async function GET(request: Request) {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json({ label: null }, { status: 200 });
    }

    const authHeader = request.headers.get("authorization") || "";
    const bearerToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const kioskToken = (request.headers.get("x-kiosk-token") || "").trim();

    if (!bearerToken && !kioskToken) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401 }
      );
    }

    const supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {},
      },
    });

    let authorized = false;
    let callerKey = "";
    if (bearerToken) {
      const { data } = await supabase.auth.getUser(bearerToken);
      if (data?.user) {
        const { data: prof } = await supabase
          .from("profiles")
          .select("is_active, approval_status")
          .eq("id", data.user.id)
          .maybeSingle();
        const profile = prof as {
          is_active?: boolean;
          approval_status?: string;
        } | null;
        if (
          profile &&
          profile.is_active === true &&
          profile.approval_status === "approved"
        ) {
          authorized = true;
          callerKey = `user:${data.user.id}`;
        }
      }
    }
    if (!authorized && kioskToken) {
      const { data } = await supabase.rpc("verify_kiosk_token", {
        p_token: kioskToken,
      });
      if ((data as { valid?: boolean } | null)?.valid) {
        authorized = true;
        callerKey = `kiosk:${kioskToken.slice(0, 12)}`;
      }
    }

    if (!authorized) {
      return NextResponse.json(
        { error: "Unauthorized request." },
        { status: 401 }
      );
    }

    if (isGeocodeRateLimited(callerKey)) {
      return NextResponse.json(
        { error: "Too many geocode requests. Please wait a moment." },
        { status: 429 }
      );
    }

    const { searchParams } = new URL(request.url);
    const lat = Number(searchParams.get("lat"));
    const lng = Number(searchParams.get("lng"));

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return NextResponse.json(
        { error: "Valid lat and lng query parameters are required." },
        { status: 400 }
      );
    }

    const cacheKey = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    const cached = GEOCODE_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return NextResponse.json({ label: cached.label, cached: true });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=16`,
      {
        headers: {
          Accept: "application/json",
          "User-Agent": "VilFreshAttendance/1.0 (admin@vilfresh.in)",
        },
        signal: controller.signal,
      }
    );
    clearTimeout(timer);

    if (!res.ok) {
      return NextResponse.json({ label: null });
    }

    const data = (await res.json()) as {
      display_name?: string;
      address?: {
        suburb?: string;
        neighbourhood?: string;
        road?: string;
        city?: string;
        town?: string;
        village?: string;
        state?: string;
      };
    };

    let label: string | null = null;
    const addr = data.address;
    if (addr) {
      const parts = [
        addr.road || addr.neighbourhood || addr.suburb,
        addr.city || addr.town || addr.village,
        addr.state,
      ].filter(Boolean);
      if (parts.length > 0) label = parts.join(", ");
    }
    if (!label && data.display_name) {
      label = data.display_name.split(",").slice(0, 3).join(",").trim();
    }

    if (label) {
      GEOCODE_CACHE.set(cacheKey, {
        label,
        expiresAt: Date.now() + CACHE_TTL_MS,
      });
      if (GEOCODE_CACHE.size > 500) {
        const firstKey = GEOCODE_CACHE.keys().next().value;
        if (firstKey) GEOCODE_CACHE.delete(firstKey);
      }
    }

    return NextResponse.json({ label });
  } catch {
    return NextResponse.json({ label: null });
  }
}
