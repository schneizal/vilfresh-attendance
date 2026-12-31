"use client";

import { useEffect } from "react";
import { Camera, MapPin, RefreshCw, ShieldAlert } from "lucide-react";

export type PermissionProblemKind = "location" | "camera";
export type PermissionProblemReason = "denied" | "unavailable" | "timeout" | "weak";

interface PermissionHelpCardProps {
  kind: PermissionProblemKind;
  reason: PermissionProblemReason;
  message?: string | null;
  busy?: boolean;
  dark?: boolean;
  onRetry: () => void;
}

/**
 * Plain-language recovery guide shown when a user accidentally blocks
 * Location or Camera access or has device GPS/camera turned off.
 * Automatically triggers `onRetry` if the user changes the browser permission.
 */
export function PermissionHelpCard({
  kind,
  reason,
  message,
  busy = false,
  dark = false,
  onRetry,
}: PermissionHelpCardProps) {
  const label = kind === "location" ? "Location" : "Camera";
  const Icon = kind === "location" ? MapPin : Camera;

  useEffect(() => {
    if (
      reason !== "denied" ||
      typeof navigator === "undefined" ||
      !navigator.permissions?.query
    ) {
      return;
    }

    let permStatus: PermissionStatus | null = null;
    let active = true;
    const permName = kind === "location" ? "geolocation" : "camera";

    void navigator.permissions
      .query({ name: permName as PermissionName })
      .then((status) => {
        if (!active) return;
        permStatus = status;
        status.onchange = () => {
          if (status.state === "granted") {
            onRetry();
          }
        };
      })
      .catch(() => {
        // Safari/older browsers do not support camera permission query
      });

    return () => {
      active = false;
      if (permStatus) permStatus.onchange = null;
    };
  }, [kind, onRetry, reason]);

  const title =
    reason === "denied"
      ? `${label} is Blocked`
      : reason === "weak"
      ? "Location Signal is Weak"
      : reason === "timeout"
      ? `${label} Took Too Long`
      : `${label} is Turned Off`;

  const cardClass = dark
    ? "rounded-2xl border border-gold/35 bg-white/10 p-5 text-left text-cream"
    : "vf-card border-danger/25 bg-red-50/40 p-5 text-left";

  const stepBoxClass = dark
    ? "rounded-xl bg-black/25 p-3.5 text-xs text-cream/90 space-y-2"
    : "rounded-xl border border-line bg-white p-3.5 text-xs text-ink-soft space-y-2";

  return (
    <div role="alert" className={cardClass}>
      <div className="flex items-start gap-3">
        <span
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
            dark ? "bg-gold/20 text-gold-light" : "bg-danger/10 text-danger"
          }`}
        >
          {reason === "denied" ? (
            <ShieldAlert className="h-4 w-4" />
          ) : (
            <Icon className="h-4 w-4" />
          )}
        </span>
        <div className="space-y-1">
          <p className={`text-sm font-semibold ${dark ? "text-white" : "text-ink"}`}>
            {title}
          </p>
          <p className={`text-xs leading-relaxed ${dark ? "text-cream/80" : "text-ink-muted"}`}>
            {message ||
              (reason === "denied"
                ? `You need to allow ${label} so we can record your check-in.`
                : `Please check your phone's ${label} setting and try again.`)}
          </p>
        </div>
      </div>

      {reason === "denied" && (
        <div className={`mt-3.5 ${stepBoxClass}`}>
          <p className={`font-semibold ${dark ? "text-gold-light" : "text-ink"}`}>
            How to turn {label} back on (3 easy steps):
          </p>
          <ol className="list-decimal space-y-1.5 pl-4 leading-relaxed">
            <li>
              Tap the <strong>Lock / Settings icon</strong> (or{" "}
              <strong>AA</strong> on iPhone) at the top next to the website
              address.
            </li>
            <li>
              Tap <strong>Permissions</strong> (or <strong>Website Settings</strong>)
              and switch <strong>{label}</strong> to <strong>Allow</strong>.
            </li>
            <li>
              Come back here and tap <strong>Try Again</strong> below.
            </li>
          </ol>
        </div>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onRetry}
          className={
            dark
              ? "inline-flex min-h-[42px] items-center gap-2 rounded-full bg-gold px-5 py-2 text-xs font-semibold text-forest-deep transition hover:bg-gold-light disabled:opacity-50"
              : "vf-btn-primary"
          }
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          {busy ? "Checking..." : "Try Again"}
        </button>

        {reason === "denied" && (
          <button
            type="button"
            onClick={() => window.location.reload()}
            className={
              dark
                ? "inline-flex min-h-[42px] items-center rounded-full border border-white/25 px-4 py-2 text-xs font-medium text-cream hover:bg-white/10"
                : "vf-btn-ghost"
            }
          >
            Refresh Page
          </button>
        )}
      </div>
    </div>
  );
}
