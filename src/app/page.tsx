"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight } from "lucide-react";
import { InstallAppButton } from "@/components/InstallAppButton";
import { PageLoader } from "@/components/PageLoader";
import { useAuth } from "@/context/AuthContext";

const STANDALONE_DISPLAY_MODES = [
  "(display-mode: standalone)",
  "(display-mode: minimal-ui)",
  "(display-mode: fullscreen)",
  "(display-mode: window-controls-overlay)",
  "(display-mode: tabbed)",
] as const;

function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  const matchesDisplayMode = STANDALONE_DISPLAY_MODES.some(
    (query) => window.matchMedia(query).matches
  );
  const iosStandalone =
    (window.navigator as Navigator & { standalone?: boolean }).standalone ===
    true;
  const androidTwa =
    typeof document !== "undefined" &&
    document.referrer.startsWith("android-app://");
  return matchesDisplayMode || iosStandalone || androidTwa;
}

export default function HomePage() {
  const router = useRouter();
  const { loading, hasOwner, profile, kioskSession } = useAuth();
  const [checkedStandalone, setCheckedStandalone] = useState(false);
  const [standalone, setStandalone] = useState(false);

  useEffect(() => {
    const installed = isInstalledApp();
    setStandalone(installed);
    setCheckedStandalone(true);
  }, []);

  useEffect(() => {
    if (!checkedStandalone) return;

    if (kioskSession) {
      router.replace("/kiosk");
      return;
    }

    if (loading) return;

    if (!hasOwner) {
      router.replace("/setup");
      return;
    }

    if (profile) {
      router.replace(
        profile.role === "owner" || profile.role === "admin"
          ? "/logbook"
          : "/remote"
      );
      return;
    }

    // Inside the installed mobile/desktop app, skip the download page straight to Sign In / Register Face
    if (standalone) {
      router.replace("/login");
    }
  }, [
    checkedStandalone,
    hasOwner,
    kioskSession,
    loading,
    profile,
    router,
    standalone,
  ]);

  if (!checkedStandalone || loading || standalone || kioskSession || profile) {
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center py-8">
      <div className="vf-card w-full space-y-6 p-7 text-center sm:p-9">
        <div className="flex flex-col items-center space-y-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/icon-192.png"
            alt="VilFresh Attendance"
            className="h-20 w-20 rounded-[20px] shadow-md"
          />
          <div className="space-y-1">
            <p className="vf-eyebrow">VilFresh · Attendance App</p>
            <h1 className="font-display text-3xl font-medium tracking-tight text-ink">
              VilFresh Attendance
            </h1>
            <p className="text-sm text-ink-muted">
              Install the app on your phone for one-tap daily check-ins.
            </p>
          </div>
        </div>

        <div className="flex flex-col items-center gap-3 pt-1">
          <div className="flex w-full justify-center">
            <InstallAppButton variant="hero" label="Download & Install App" />
          </div>
          <Link
            href="/login?tab=request"
            className="vf-btn-primary w-full max-w-xs"
          >
            Register Your Face
            <ArrowRight className="h-4 w-4" />
          </Link>
        </div>

        <div className="flex items-center justify-center gap-5 border-t border-line pt-4 text-xs font-semibold text-moss">
          <Link href="/login" className="hover:underline">
            Sign In
          </Link>
          <span className="h-3 w-px bg-line" aria-hidden="true" />
          <Link href="/login?tab=kiosk" className="hover:underline">
            Pair Kiosk
          </Link>
        </div>
      </div>
    </div>
  );
}
