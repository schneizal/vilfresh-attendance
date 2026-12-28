"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, BellOff } from "lucide-react";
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
  const [busy, setBusy] = useState(false);
  const [errorTitle, setErrorTitle] = useState<string | null>(null);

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

  useEffect(() => {
    if (!isPushSupported()) return;
    setSupported(true);
    let active = true;
    void getActivePushSubscription().then((sub) => {
      if (!active) return;
      if (sub) {
        setEnabled(true);
        return;
      }
      setEnabled(false);
      // For employees who already granted browser permission, silently re-subscribe and keep it active
      if (
        profile?.role === "employee" &&
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        void enablePushForProfile().catch(() => {
          // Non-fatal if silent resubscribe fails
        });
      }
    });
    return () => {
      active = false;
    };
  }, [enablePushForProfile, profile]);

  if (!supported || !profile || kioskSession) return null;

  const isStaff = profile.role === "owner" || profile.role === "admin";
  // Once an employee enables alerts, hide the toggle completely so it stays active
  if (!isStaff && enabled) return null;

  const handleToggle = async () => {
    setBusy(true);
    setErrorTitle(null);
    try {
      if (isStaff && enabled) {
        await unsubscribeDeviceFromPush();
        setEnabled(false);
      } else {
        await enablePushForProfile();
      }
    } catch (err) {
      setErrorTitle(
        err instanceof Error
          ? err.message
          : "Could not change notification setting."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void handleToggle()}
      className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/30 disabled:opacity-50 ${
        errorTitle
          ? "border border-danger/40 bg-red-50 text-danger"
          : enabled
          ? "bg-forest/10 text-forest hover:bg-forest/15"
          : "border border-line bg-white text-ink-soft hover:bg-cream-d hover:text-ink"
      }`}
      title={
        errorTitle ||
        (isStaff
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
      {enabled || !isStaff ? (
        <Bell className="h-3.5 w-3.5 text-moss" />
      ) : (
        <BellOff className="h-3.5 w-3.5" />
      )}
      <span className="hidden md:inline">
        {busy
          ? "..."
          : isStaff
          ? enabled
            ? "Alerts On"
            : "Alerts"
          : "Enable Alerts"}
      </span>
    </button>
  );
}
