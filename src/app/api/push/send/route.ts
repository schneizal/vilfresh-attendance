import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import * as webpush from "web-push";

export const runtime = "nodejs";

const ALLOWED_EVENTS = new Set([
  "late_alert",
  "remote_exception",
  "account_request",
  "test",
]);

interface PushRequestBody {
  eventType?: string;
  title?: string;
  body?: string;
  url?: string;
  employeeId?: string | null;
  targetEndpoint?: string | null;
}

interface StoredPushSub {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

function sanitizeInternalUrl(raw?: string): string {
  if (typeof raw !== "string") return "/logbook";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return "/logbook";
  }
  return trimmed.slice(0, 120);
}

export async function POST(request: Request) {
  try {
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT || "mailto:admin@vilfresh.in";
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!publicKey || !privateKey) {
      return NextResponse.json(
        { ok: false, error: "VAPID keys are not configured on the server." },
        { status: 500 }
      );
    }

    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json(
        { ok: false, error: "Supabase is not configured." },
        { status: 500 }
      );
    }

    let payload: PushRequestBody;
    try {
      payload = (await request.json()) as PushRequestBody;
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    if (!payload.eventType || !ALLOWED_EVENTS.has(payload.eventType)) {
      return NextResponse.json(
        { ok: false, error: "Invalid eventType." },
        { status: 400 }
      );
    }

    webpush.setVapidDetails(subject, publicKey, privateKey);

    const authHeader = request.headers.get("authorization") || "";
    const bearerToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const kioskToken = (request.headers.get("x-kiosk-token") || "").trim();

    const supabase = createClient(supabaseUrl, supabaseKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {},
      },
    });

    let authorized = false;
    if (bearerToken) {
      const { data: userData } = await supabase.auth.getUser(bearerToken);
      if (userData?.user) authorized = true;
    }
    if (!authorized && kioskToken && payload.eventType === "late_alert") {
      const { data: kioskCheck } = await supabase.rpc("verify_kiosk_token", {
        p_token: kioskToken,
      });
      if ((kioskCheck as { valid?: boolean } | null)?.valid) {
        authorized = true;
      }
    }

    if (!authorized) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized push request." },
        { status: 401 }
      );
    }

    const { data, error } = await supabase.rpc("get_push_targets_for_dispatch", {
      p_event_type: payload.eventType,
      p_employee_id: payload.employeeId ?? null,
      p_target_endpoint: payload.targetEndpoint ?? null,
      p_kiosk_token: kioskToken || null,
    });

    if (error) {
      const status = error.message.toLowerCase().includes("unauthorized")
        ? 401
        : 500;
      return NextResponse.json(
        { ok: false, error: error.message },
        { status }
      );
    }

    const targets = (data ?? []) as StoredPushSub[];

    let sent = 0;
    let failed = 0;
    const expiredIds: string[] = [];

    const safeTitle = String(payload.title || "VilFresh Attendance")
      .trim()
      .slice(0, 100);
    const safeBody = String(payload.body || "New attendance notification")
      .trim()
      .slice(0, 300);
    const safeUrl = sanitizeInternalUrl(payload.url);

    const notificationJson = JSON.stringify({
      title: safeTitle,
      body: safeBody,
      url: safeUrl,
      tag: `vilfresh-${payload.eventType}`,
    });

    await Promise.all(
      targets.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            notificationJson
          );
          sent += 1;
        } catch (err: unknown) {
          failed += 1;
          const statusCode =
            typeof err === "object" && err !== null && "statusCode" in err
              ? Number((err as { statusCode?: number }).statusCode)
              : 0;
          if (statusCode === 404 || statusCode === 410) {
            expiredIds.push(sub.id);
          }
        }
      })
    );

    if (expiredIds.length > 0) {
      await supabase.rpc("deactivate_expired_push_subscriptions", {
        p_ids: expiredIds,
        p_kiosk_token: kioskToken || null,
      });
    }

    if (targets.length > 0 && sent === 0 && failed > 0) {
      return NextResponse.json(
        {
          ok: false,
          matchedDevices: targets.length,
          sent,
          failed,
          error: "All push notification deliveries failed.",
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      ok: true,
      matchedDevices: targets.length,
      sent,
      failed,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Push delivery failed.",
      },
      { status: 500 }
    );
  }
}
