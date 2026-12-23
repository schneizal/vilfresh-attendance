"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Lock, LogOut } from "lucide-react";
import { InstallAppButton } from "@/components/InstallAppButton";
import { PushNotificationButton } from "@/components/PushNotificationButton";
import { useAuth } from "@/context/AuthContext";
import { unlockKioskWithExitPin } from "@/lib/authService";

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { profile, kioskSession, setKioskSession, signOut } = useAuth();

  const [showExitModal, setShowExitModal] = useState(false);
  const [exitPinInput, setExitPinInput] = useState("");
  const [exitError, setExitError] = useState<string | null>(null);

  const handleUnlockKiosk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!kioskSession) return;
    setExitError(null);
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
    }
  };

  if (kioskSession) {
    return (
      <>
        <header className="sticky top-0 z-30 border-b border-gray-200 bg-white">
          <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
            <div className="flex items-center gap-2.5">
              <img
                src="/vilfresh-logo.png"
                alt="VilFresh"
                className="h-9 w-auto object-contain"
              />
              <span className="border-l border-gray-200 pl-2.5 text-xs font-medium text-green-700">
                Kiosk · {kioskSession.hub_name}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <InstallAppButton />
              <button
                type="button"
                onClick={() => {
                  setExitError(null);
                  setShowExitModal(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
              >
                <Lock className="h-3.5 w-3.5" />
                Exit Kiosk
              </button>
            </div>
          </div>
        </header>

        {showExitModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <form
              onSubmit={handleUnlockKiosk}
              className="w-full max-w-xs space-y-3 rounded-xl bg-white p-5 shadow-lg"
            >
              <h2 className="text-base font-semibold text-gray-900">
                Unlock Kiosk Mode
              </h2>
              <p className="text-xs text-gray-500">
                Enter the Admin Exit PIN for {kioskSession.hub_name}.
              </p>
              {exitError && (
                <p className="text-xs text-red-600">{exitError}</p>
              )}
              <input
                type="password"
                inputMode="numeric"
                required
                value={exitPinInput}
                onChange={(e) => setExitPinInput(e.target.value)}
                placeholder="Exit PIN"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-center font-mono text-lg tracking-widest focus:border-green-600 focus:outline-none"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowExitModal(false)}
                  className="flex-1 rounded-lg border border-gray-200 py-2 text-xs font-medium text-gray-600 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="flex-1 rounded-lg bg-green-600 py-2 text-xs font-medium text-white hover:bg-green-700"
                >
                  Unlock
                </button>
              </div>
            </form>
          </div>
        )}
      </>
    );
  }

  const navItems =
    profile?.role === "owner"
      ? [
          { href: "/logbook", label: "Logbook" },
          { href: "/employees", label: "Registration" },
          { href: "/kiosks", label: "Kiosks" },
          { href: "/accounts", label: "Accounts" },
          { href: "/remote", label: "Remote" },
        ]
      : profile?.role === "admin"
      ? [
          { href: "/logbook", label: "Logbook" },
          { href: "/employees", label: "Registration" },
          { href: "/kiosks", label: "Kiosks" },
          { href: "/accounts", label: "Accounts" },
          { href: "/remote", label: "Remote" },
        ]
      : profile?.role === "employee"
      ? [
          { href: "/remote", label: "Remote Check-In" },
          { href: "/my-attendance", label: "My Attendance" },
        ]
      : [];

  return (
    <header className="sticky top-0 z-30 border-b border-gray-200 bg-white">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <Link href="/" className="flex items-center">
          <img
            src="/vilfresh-logo.png"
            alt="VilFresh"
            className="h-9 w-auto object-contain"
          />
        </Link>

        {navItems.length > 0 && (
          <nav className="flex items-center gap-1 overflow-x-auto">
            {navItems.map(({ href, label }) => {
              const active = pathname === href;
              return (
                <Link
                  key={href}
                  href={href}
                  className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition ${
                    active
                      ? "bg-green-50 text-green-700"
                      : "text-gray-600 hover:text-gray-900"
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
              <span className="hidden text-xs font-medium capitalize text-green-700 sm:inline">
                {profile.role}
              </span>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  router.replace("/login");
                }}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-gray-500 hover:text-gray-900"
                title={`Sign out (${profile.email})`}
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
