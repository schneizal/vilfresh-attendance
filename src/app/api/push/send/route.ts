import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import * as webpush from "web-push";

export const runtime = "nodejs";

interface PushRequestBody {
  eventType: "late_alert" | "remote_exception" | "account_request" | "test";
  title: string;
  body: string;
  url?: string;
  employeeId?: string | null;
  targetEndpoint?: string | null;
}

interface StoredPushSub {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  user_role: string;
  employee_id: string | null;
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

    webpush.setVapidDetails(subject, publicKey, privateKey);

    const payload = (await request.json()) as PushRequestBody;
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Require either a valid authenticated user JWT OR an active paired kiosk token
    const authHeader = request.headers.get("authorization") || "";
    const bearerToken = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    const kioskToken = (request.headers.get("x-kiosk-token") || "").trim();

    let authorized = false;
    if (bearerToken) {
      const { data: userData } = await supabase.auth.getUser(bearerToken);
      if (userData?.user) authorized = true;
    }
    if (!authorized && kioskToken) {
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

    const { data, error } = await supabase
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth, user_role, employee_id")
      .eq("is_active", true);

    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 500 }
      );
    }

    const allSubs = (data ?? []) as StoredPushSub[];

    // Select target devices based on event type
    const targets = allSubs.filter((sub) => {
      if (payload.eventType === "test") {
        if (payload.targetEndpoint) {
          return sub.endpoint === payload.targetEndpoint;
        }
        return true;
      }
      // Owners and Admins receive all late alerts and remote exceptions
      if (sub.user_role === "owner" || sub.user_role === "admin") {
        return true;
      }
      // Employees receive late alerts about themselves
      if (
        payload.eventType === "late_alert" &&
        payload.employeeId &&
        sub.employee_id === payload.employeeId
      ) {
        return true;
      }
      return false;
    });

    let sent = 0;
    let failed = 0;
    const expiredIds: string[] = [];

    const notificationJson = JSON.stringify({
      title: payload.title || "VilFresh Attendance",
      body: payload.body || "New attendance notification",
      url: payload.url || "/logbook",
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
      await supabase
        .from("push_subscriptions")
        .update({ is_active: false })
        .in("id", expiredIds);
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
