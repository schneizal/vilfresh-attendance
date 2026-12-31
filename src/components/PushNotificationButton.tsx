"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellOff, X } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  getActivePushSubscription,
  isPushSupported,
  subscribeDeviceToPush,
  unsubscribeDeviceFromPush,
} from "@/lib/pushService";
import { getSupabaseClient } from "@/lib/supabase";

export function PushNotificationButton() {
  const { profile, kioskSession } = useAuth();
  const [supported, setSupported] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showFeedback = useCallback(
    (type: "ok" | "err", text: string, autoDismissMs?: number) => {
      if (dismissTimerRef.current) {
        clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
      setFeedback({ type, text });
      if (autoDismissMs) {
        dismissTimerRef.current = setTimeout(() => {
          setFeedback(null);
        }, autoDismissMs);
      }
    },
    []
  );

  useEffect(() => {
    return () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    };
  }, []);

  const enablePushForProfile = useCallback(async () => {
    if (!profile) return;
    let empId = profile.employee_id ?? null;
    if (!empId && profile.role === "employee") {
      const supabase = getSupabaseClient();
      if (supabase) {
        const { data } = await supabase
          .from("employees")
          .select("id")
          .ilike("email", profile.email)
          .eq("is_active", true)
          .maybeSingle();
        empId = (data as { id?: string } | null)?.id ?? null;
      }
    }

    await subscribeDeviceToPush({
      role: profile.role,
      profileId: profile.id,
      employeeId: empId,
    });
    setEnabled(true);
  }, [profile]);

  const syncPushState = useCallback(
    async (allowSilentResubscribe: boolean) => {
      if (!isPushSupported()) return;
      const currentPerm = Notification.permission;
      setPermission(currentPerm);

      if (currentPerm === "denied") {
        setEnabled(false);
        return;
      }

      const sub = await getActivePushSubscription();
      if (sub) {
        setEnabled(true);
        return;
      }

      setEnabled(false);
      // For employees who already granted browser permission, silently re-subscribe and keep it active
      if (
        allowSilentResubscribe &&
        profile?.role === "employee" &&
        currentPerm === "granted"
      ) {
        void enablePushForProfile().catch(() => {
          // Non-fatal if silent resubscribe fails
        });
      }
    },
    [enablePushForProfile, profile?.role]
  );

  useEffect(() => {
    if (!isPushSupported()) return;
    setSupported(true);
    let active = true;
    void syncPushState(true).then(() => {
      if (!active) return;
    });

    const handleFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      const nextPerm = Notification.permission;
      setPermission(nextPerm);
      if (nextPerm !== "denied") {
        setFeedback((prev) => (prev?.type === "err" ? null : prev));
      }
      void syncPushState(false);
    };

    window.addEventListener("focus", handleFocusOrVisible);
    document.addEventListener("visibilitychange", handleFocusOrVisible);
    return () => {
      active = false;
      window.removeEventListener("focus", handleFocusOrVisible);
      document.removeEventListener("visibilitychange", handleFocusOrVisible);
    };
  }, [syncPushState]);

  if (!supported || !profile || kioskSession) return null;

  const isStaff = profile.role === "owner" || profile.role === "admin";
  // Once an employee enables alerts, hide the toggle completely so it stays active
  if (!isStaff && enabled) return null;

  const handleToggle = async () => {
    setBusy(true);
    setFeedback(null);
    const currentPerm =
      typeof Notification !== "undefined" ? Notification.permission : "default";
    setPermission(currentPerm);

    try {
      if (isStaff && enabled) {
        await unsubscribeDeviceFromPush();
        setEnabled(false);
        showFeedback("ok", "Push alerts turned off for this device.", 3500);
      } else {
        await enablePushForProfile();
        setPermission("granted");
        showFeedback("ok", "Push alerts enabled for this device.", 3500);
      }
    } catch (err) {
      const nextPerm =
        typeof Notification !== "undefined" ? Notification.permission : "default";
      setPermission(nextPerm);
      if (nextPerm === "denied") {
        setEnabled(false);
      }
      showFeedback(
        "err",
        err instanceof Error
          ? err.message
          : "Could not change notification setting."
      );
    } finally {
      setBusy(false);
    }
  };

  const isBlocked = permission === "denied" || feedback?.type === "err";

  return (
    <div className="relative">
      <button
        type="button"
        disabled={busy}
        onClick={() => void handleToggle()}
        className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/30 disabled:opacity-50 ${
          isBlocked
            ? "border border-danger/40 bg-red-50 text-danger hover:bg-red-100/70"
            : enabled
            ? "bg-forest/10 text-forest hover:bg-forest/15"
            : "border border-line bg-white text-ink-soft hover:bg-cream-d hover:text-ink"
        }`}
        title={
          feedback?.text ||
          (permission === "denied"
            ? "Notifications blocked in browser settings"
            : isStaff
            ? enabled
              ? "Alerts on (click to turn off)"
              : "Enable push alerts"
            : "Enable push alerts")
        }
        aria-label={
          isStaff
            ? enabled
              ? "Disable push alerts"
              : "Enable push alerts"
            : "Enable push alerts"
        }
      >
        {enabled || (!isStaff && !isBlocked) ? (
          <Bell className="h-3.5 w-3.5 text-moss" />
        ) : (
          <BellOff className="h-3.5 w-3.5" />
        )}
        <span className="hidden md:inline">
          {busy
            ? "Updating..."
            : permission === "denied"
            ? "Alerts Blocked"
            : isStaff
            ? enabled
              ? "Alerts On"
              : "Alerts"
            : "Enable Alerts"}
        </span>
      </button>

      {feedback && (
        <div
          role={feedback.type === "err" ? "alert" : "status"}
          className={`absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border p-3 text-xs shadow-lg ${
            feedback.type === "err"
              ? "border-danger/30 bg-white text-danger"
              : "border-moss/25 bg-white text-forest"
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="leading-relaxed font-medium">{feedback.text}</p>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Dismiss notification message"
              className="shrink-0 rounded p-0.5 text-ink-muted hover:bg-cream-d hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
