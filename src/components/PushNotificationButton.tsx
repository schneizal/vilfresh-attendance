"use client";

import { useEffect, useState } from "react";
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

  useEffect(() => {
    if (!isPushSupported()) return;
    setSupported(true);
    void getActivePushSubscription().then((sub) => setEnabled(Boolean(sub)));
  }, [profile]);

  // Only show for signed-in human accounts (hidden in locked Kiosk mode)
  if (!supported || !profile || kioskSession) return null;

  const handleToggle = async () => {
    setBusy(true);
    setErrorTitle(null);
    try {
      if (enabled) {
        await unsubscribeDeviceFromPush();
        setEnabled(false);
      } else {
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
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
        errorTitle
          ? "border border-red-200 text-red-600"
          : enabled
          ? "bg-green-50 text-green-700 hover:bg-green-100"
          : "border border-gray-200 text-gray-600 hover:bg-gray-50 hover:text-gray-900"
      }`}
      title={
        errorTitle ||
        (enabled ? "Alerts on (click to turn off)" : "Enable push alerts")
      }
    >
      {enabled ? (
        <Bell className="h-3.5 w-3.5 text-green-600" />
      ) : (
        <BellOff className="h-3.5 w-3.5" />
      )}
      <span className="hidden sm:inline">
        {busy ? "..." : enabled ? "Alerts On" : "Alerts"}
      </span>
    </button>
  );
}
