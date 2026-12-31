"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  CalendarCheck2,
  ClipboardList,
  Lock,
  LogOut,
  MapPin,
  Monitor,
  UserPlus,
  Users,
} from "lucide-react";
import { InstallAppButton } from "@/components/InstallAppButton";
import { PushNotificationButton } from "@/components/PushNotificationButton";
import { VilfreshBrandMark } from "@/components/VilfreshBrandMark";
import { useAuth } from "@/context/AuthContext";
import { unlockKioskWithExitPin } from "@/lib/authService";

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, kioskSession, setKioskSession, signOut } = useAuth();

  const [showExitModal, setShowExitModal] = useState(false);
  const [exitPinInput, setExitPinInput] = useState("");
  const [exitError, setExitError] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const handleUnlockKiosk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kioskSession || unlocking) return;
    setExitError(null);
    setUnlocking(true);
    try {
      const ok = await unlockKioskWithExitPin(
        kioskSession.device_token,
        exitPinInput
      );
      if (!ok) {
        setExitError("Incorrect Admin Exit PIN.");
        return;
      }
      setKioskSession(null);
      setShowExitModal(false);
      setExitPinInput("");
      router.replace("/login");
    } catch (err) {
      setExitError(err instanceof Error ? err.message : "Unlock failed.");
    } finally {
      setUnlocking(false);
    }
  };

  if (kioskSession) {
    return (
      <>
        <header className="sticky top-0 z-30 border-b border-white/10 bg-forest-deep/95 text-cream backdrop-blur-md">
          <div className="mx-auto flex h-[64px] max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
            <div className="flex items-center gap-3">
              <VilfreshBrandMark onDark className="h-7 w-auto" />
              <span className="border-l border-white/20 pl-3 text-xs font-medium text-gold-light">
                {kioskSession.hub_name}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <InstallAppButton dark />
              <button
                type="button"
                onClick={() => {
                  setExitError(null);
                  setShowExitModal(true);
                }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-white/20 px-3.5 py-1.5 text-xs font-medium text-cream transition hover:bg-white/10"
              >
                <Lock className="h-3.5 w-3.5" />
                Exit Kiosk
              </button>
            </div>
          </div>
        </header>

        {showExitModal && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="kiosk-unlock-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
            onClick={() => {
              if (unlocking) return;
              setShowExitModal(false);
              setExitPinInput("");
              setExitError(null);
            }}
          >
            <form
              onSubmit={handleUnlockKiosk}
              onClick={(e) => e.stopPropagation()}
              className="animate-vf-in vf-card w-full max-w-xs space-y-4 p-6"
            >
              <div>
                <p className="vf-eyebrow">Admin Control</p>
                <h2
                  id="kiosk-unlock-title"
                  className="font-display mt-1 text-xl font-medium text-ink"
                >
                  Unlock Kiosk Mode
                </h2>
                <p className="mt-1 text-xs text-ink-muted">
                  Enter the Exit PIN for {kioskSession.hub_name}.
                </p>
              </div>
              {exitError && (
                <p className="border-l-2 border-danger pl-2.5 text-xs font-medium text-danger">
                  {exitError}
                </p>
              )}
              <div>
                <label htmlFor="exit-pin-input" className="sr-only">
                  Admin Exit PIN
                </label>
                <input
                  id="exit-pin-input"
                  type="password"
                  inputMode="numeric"
                  required
                  value={exitPinInput}
                  onChange={(e) => setExitPinInput(e.target.value)}
                  placeholder="Exit PIN"
                  className="vf-input text-center font-mono text-lg tracking-[0.25em]"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={unlocking}
                  onClick={() => {
                    setShowExitModal(false);
                    setExitPinInput("");
                    setExitError(null);
                  }}
                  className="vf-btn-ghost flex-1"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={unlocking}
                  className="vf-btn-primary flex-1"
                >
                  {unlocking ? "Unlocking..." : "Unlock"}
                </button>
              </div>
            </form>
          </div>
        )}
      </>
    );
  }

  const navItems =
    profile?.role === "owner" || profile?.role === "admin"
      ? [
          { href: "/logbook", label: "Logbook", shortLabel: "Logbook", icon: ClipboardList },
          { href: "/employees", label: "Registration", shortLabel: "Staff", icon: UserPlus },
          { href: "/kiosks", label: "Kiosks", shortLabel: "Kiosks", icon: Monitor },
          { href: "/accounts", label: "Accounts", shortLabel: "Accounts", icon: Users },
          { href: "/remote", label: "Remote", shortLabel: "Remote", icon: MapPin },
          { href: "/my-attendance", label: "My Logs", shortLabel: "Mine", icon: CalendarCheck2 },
        ]
      : profile?.role === "employee"
      ? [
          { href: "/remote", label: "Remote Check-In", shortLabel: "Check-In", icon: MapPin },
          { href: "/my-attendance", label: "My Attendance", shortLabel: "History", icon: CalendarCheck2 },
        ]
      : [];

  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-cream/92 backdrop-blur-md">
        <div className="mx-auto flex h-[66px] max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Link
            href="/"
            className="flex min-h-[44px] items-center gap-2.5 rounded-lg pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/30"
          >
            <VilfreshBrandMark className="h-9 w-auto" />
            <span className="hidden border-l border-line pl-2.5 text-[10px] font-semibold uppercase tracking-[0.16em] text-moss sm:block">
              Attendance
            </span>
          </Link>

          {navItems.length > 0 && (
            <nav
              aria-label="Primary navigation"
              className="hidden items-center gap-1 sm:flex"
            >
              {navItems.map(({ href, label }) => {
                const active = pathname === href;
                return (
                  <Link
                    key={href}
                    href={href}
                    className={`whitespace-nowrap rounded-full px-3.5 py-2 text-[13px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/30 ${
                      active
                        ? "bg-forest text-white shadow-sm"
                        : "text-ink-soft hover:bg-cream-d hover:text-ink"
                    }`}
                  >
                    {label}
                  </Link>
                );
              })}
            </nav>
          )}

          <div className="flex items-center gap-2">
            <PushNotificationButton />
            <InstallAppButton />

            {profile && (
              <>
                <span className="hidden rounded-full bg-cream-d px-2.5 py-1 text-[11px] font-semibold capitalize text-moss md:inline-flex">
                  {profile.role}
                </span>
                <button
                  type="button"
                  disabled={signingOut}
                  onClick={async () => {
                    if (signingOut) return;
                    setSigningOut(true);
                    try {
                      await signOut();
                      router.replace("/login");
                    } finally {
                      setSigningOut(false);
                    }
                  }}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink-soft transition hover:bg-cream-d hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/30 disabled:opacity-50"
                  title={`Sign out (${profile.email})`}
                  aria-label="Sign out"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden lg:inline">
                    {signingOut ? "Signing out..." : "Sign Out"}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Thumb-friendly Mobile Bottom Navigation Bar */}
      {navItems.length > 0 && (
        <nav
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-cream/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur-md sm:hidden"
        >
          <div className="flex items-stretch justify-around">
            {navItems.map(({ href, shortLabel, icon: Icon }) => {
              const active = pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  className={`flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-semibold transition ${
                    active ? "text-forest" : "text-ink-muted"
                  }`}
                >
                  <span
                    className={`flex h-7 w-10 items-center justify-center rounded-full transition ${
                      active ? "bg-forest text-white" : ""
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="truncate">{shortLabel}</span>
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </>
  );
}
