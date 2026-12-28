import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const runtime = "nodejs";

const GEOCODE_CACHE = new Map<string, { label: string; expiresAt: number }>();
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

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
    if (bearerToken) {
      const { data } = await supabase.auth.getUser(bearerToken);
      if (data?.user) authorized = true;
    }
    if (!authorized && kioskToken) {
      const { data } = await supabase.rpc("verify_kiosk_token", {
        p_token: kioskToken,
      });
      if ((data as { valid?: boolean } | null)?.valid) authorized = true;
    }

    if (!authorized) {
      return NextResponse.json(
        { error: "Unauthorized request." },
        { status: 401 }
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
