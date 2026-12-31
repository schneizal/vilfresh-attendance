"use client";

import { getSupabaseClient } from "@/lib/supabase";
import type { UserRole } from "@/types/auth";

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (!isPushSupported()) return null;
  if (Notification.permission === "denied") return null;
  try {
    const reg =
      (await navigator.serviceWorker.getRegistration("/")) ??
      (await navigator.serviceWorker.getRegistration());
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

async function waitForServiceWorkerReady(timeoutMs = 8000): Promise<ServiceWorkerRegistration> {
  const reg = await navigator.serviceWorker.register("/sw.js");
  if (reg.active) return reg;
  return await Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error("Service worker took too long to activate. Reload the page and try again.")),
        timeoutMs
      )
    ),
  ]);
}

export async function subscribeDeviceToPush(params: {
  role: UserRole;
  profileId?: string | null;
  employeeId?: string | null;
}): Promise<PushSubscription> {
  if (!isPushSupported()) {
    throw new Error(
      "Push notifications require a modern browser (on iPhone, install the app to your Home Screen first)."
    );
  }

  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (!publicKey) {
    throw new Error("Push VAPID public key is not configured.");
  }

  if (Notification.permission === "denied") {
    throw new Error(
      "Notifications are blocked in your browser. Click the lock/settings icon in the address bar, allow Notifications, then try again."
    );
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notifications were blocked. Allow Notifications in your browser's site settings (address bar icon) and try again."
        : "Notification permission was dismissed. Click Alerts again and choose Allow."
    );
  }

  const reg = await waitForServiceWorkerReady();

  let subscription = await reg.pushManager.getSubscription();
  if (!subscription) {
    subscription = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh ?? "";
  const auth = json.keys?.auth ?? "";

  if (!subscription.endpoint || !p256dh || !auth) {
    throw new Error("Browser returned an incomplete push subscription.");
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    // Only link real UUID profile_id (skip synthetic preview IDs)
    const validUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const safeProfileId =
      params.profileId && validUuid.test(params.profileId)
        ? params.profileId
        : null;
    const safeEmployeeId =
      params.employeeId && validUuid.test(params.employeeId)
        ? params.employeeId
        : null;

    const { error } = await supabase.from("push_subscriptions").upsert(
      {
        user_role: params.role,
        profile_id: safeProfileId,
        employee_id: safeEmployeeId,
        endpoint: subscription.endpoint,
        p256dh,
        auth,
        user_agent: navigator.userAgent.slice(0, 200),
        is_active: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "endpoint" }
    );
    if (error) throw new Error(error.message);
  }

  return subscription;
}

export async function unsubscribeDeviceFromPush(): Promise<void> {
  const sub = await getActivePushSubscription();
  if (!sub) return;

  const endpoint = sub.endpoint;
  const unsubscribed = await sub.unsubscribe();
  if (!unsubscribed) {
    throw new Error("Could not turn off push notifications in this browser.");
  }

  const supabase = getSupabaseClient();
  if (supabase) {
    try {
      await supabase
        .from("push_subscriptions")
        .update({ is_active: false })
        .eq("endpoint", endpoint);
    } catch {
      // Browser subscription is already removed; ignore DB sync errors
    }
  }
}

export async function dispatchPushAlert(payload: {
  eventType: "late_alert" | "remote_exception" | "account_request" | "test";
  title: string;
  body: string;
  url?: string;
  employeeId?: string | null;
  targetEndpoint?: string | null;
  kioskToken?: string | null;
}): Promise<{ ok: boolean; sent?: number; error?: string }> {
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const supabase = getSupabaseClient();
    if (supabase) {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        headers.Authorization = `Bearer ${session.access_token}`;
      }
    }

    if (payload.kioskToken) {
      headers["x-kiosk-token"] = payload.kioskToken;
    }

    const res = await fetch("/api/push/send", {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      ok: boolean;
      sent?: number;
      error?: string;
    };
    return data;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Network error sending push.",
    };
  }
}

export async function sendTestPushToThisDevice(): Promise<string> {
  const sub = await getActivePushSubscription();
  if (!sub) {
    throw new Error("Enable Alerts first using the bell button in the header.");
  }

  const res = await dispatchPushAlert({
    eventType: "test",
    title: "VilFresh Attendance",
    body: "Push notifications are active! You will receive instant late & remote check-in alerts here.",
    url: "/logbook",
    targetEndpoint: sub.endpoint,
  });

  if (res.ok && (res.sent ?? 0) > 0) {
    return "Test push notification sent to this device!";
  }

  // Graceful direct ServiceWorker notification fallback if local browser blocks external push relay
  if (Notification.permission === "granted") {
    const reg = await navigator.serviceWorker.ready;
    await reg.showNotification("VilFresh Attendance", {
      body: "Local push notifications are active on this device.",
      icon: "/icon-192.png",
      tag: "vilfresh-test",
    });
    return "Test notification displayed on this device!";
  }

  throw new Error(res.error || "Could not deliver test push notification.");
}
