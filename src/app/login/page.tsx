"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  pairKioskWithPin,
  sendPasswordResetEmail,
  signInWithEmailPassword,
  signInWithGoogleOAuth,
  signUpWithEmailPassword,
  submitAccountForApproval,
} from "@/lib/authService";
import { dispatchPushAlert } from "@/lib/pushService";

type LoginTab = "signin" | "request" | "kiosk";

const DEPARTMENTS = [
  "Delivery / VillagePreneur",
  "Collection Hub",
  "Dairy Processing & Packing",
  "Quality & Cold Chain",
  "Office & Admin",
];

export default function LoginPage() {
  const router = useRouter();
  const {
    loading,
    hasOwner,
    profile,
    pendingProfile,
    kioskSession,
    authError,
    refreshAuth,
    setKioskSession,
    signOut,
  } = useAuth();

  const [tab, setTab] = useState<LoginTab>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [department, setDepartment] = useState(DEPARTMENTS[0]);
  const [hub, setHub] = useState("");
  const [kioskPin, setKioskPin] = useState("");
  const [forgotMode, setForgotMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (kioskSession) {
      router.replace("/kiosk");
      return;
    }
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
    }
  }, [hasOwner, kioskSession, loading, profile, router]);

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await signInWithEmailPassword(email, password);
      await refreshAuth();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid email or password.");
    } finally {
      setBusy(false);
    }
  };

  const handleRequestAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await signUpWithEmailPassword(email, password, fullName, {
        phone,
        department,
        hub,
      });

      if (res.session) {
        await submitAccountForApproval({
          full_name: fullName,
          phone,
          department,
          hub,
        });
        void dispatchPushAlert({
          eventType: "account_request",
          title: "New Account Approval Request",
          body: `${fullName.trim()} (${email.trim()}) requested access to VilFresh.`,
          url: "/accounts",
        });
        await refreshAuth();
        return;
      }

      setInfo(
        "Verification link sent to your email. Confirm it, then sign in to complete your approval request."
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not submit account request. Please try again."
      );
    } finally {
      setBusy(false);
    }
  };

  const handlePairKiosk = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const session = await pairKioskWithPin(kioskPin);
      setKioskSession(session);
      router.replace("/kiosk");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Invalid or expired 6-digit PIN."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await sendPasswordResetEmail(email);
      setInfo(
        "Password reset link sent. Check your inbox (and spam folder) to set a new password."
      );
      setForgotMode(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not send reset email."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    try {
      await signInWithGoogleOAuth("/login");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Google Sign-In is not enabled yet."
      );
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-green-600" />
      </div>
    );
  }

  // Clean Pending Approval screen for applicants awaiting 1-tap approval
  if (pendingProfile) {
    return (
      <div className="mx-auto max-w-sm space-y-6 py-10">
        <div className="space-y-2">
          <img
            src="/vilfresh-logo.png"
            alt="VilFresh"
            className="h-14 w-auto object-contain"
          />
          <p className="pt-1 text-xs font-semibold uppercase tracking-wider text-green-700">
            Approval Pending
          </p>
          <h1 className="text-2xl font-bold text-gray-900">
            Request Submitted
          </h1>
          <p className="text-sm text-gray-600">
            Your account is waiting for one-tap approval from a VilFresh
            Administrator or Owner.
          </p>
        </div>

        <div className="space-y-1 border-y border-gray-200 py-4 text-sm">
          <p className="font-medium text-gray-900">{pendingProfile.full_name}</p>
          <p className="text-xs text-gray-500">{pendingProfile.email}</p>
          {(pendingProfile.requested_department ||
            pendingProfile.requested_hub) && (
            <p className="text-xs text-gray-500">
              {[
                pendingProfile.requested_department,
                pendingProfile.requested_hub,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          )}
        </div>

        <div className="space-y-2.5">
          <button
            type="button"
            onClick={() => void refreshAuth()}
            className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700"
          >
            Check Approval Status
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full rounded-lg border border-gray-200 py-2.5 text-sm font-medium text-gray-600 hover:bg-gray-50"
          >
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-sm space-y-6 py-10">
      <div className="space-y-2">
        <img
          src="/vilfresh-logo.png"
          alt="VilFresh"
          className="h-14 w-auto object-contain"
        />
        <h1 className="text-2xl font-bold text-gray-900">VilFresh Attendance</h1>
        <p className="text-sm text-gray-500">
          Sign in, request access for approval, or pair a hub kiosk device.
        </p>
      </div>

      {/* Simple underline tabs */}
      <div className="flex border-b border-gray-200 text-sm font-medium">
        {(
          [
            ["signin", "Sign In"],
            ["request", "Request Access"],
            ["kiosk", "Pair Kiosk"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setTab(key);
              setError(null);
            }}
            className={`-mb-px flex-1 whitespace-nowrap border-b-2 pb-2.5 text-xs sm:text-sm transition ${
              tab === key
                ? "border-green-600 text-green-700"
                : "border-transparent text-gray-500 hover:text-gray-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {(error || authError) && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {error || authError}
        </p>
      )}

      {info && (
        <p className="border-l-2 border-green-600 pl-3 text-xs text-green-800">
          {info}
        </p>
      )}

      {tab === "signin" && (
        <div className="space-y-4">
          {forgotMode ? (
            <form onSubmit={handleForgotPassword} className="space-y-3.5">
              <p className="text-xs text-gray-500">
                Enter your registered email and we&apos;ll send a password reset
                link.
              </p>
              <div>
                <label className="mb-1 block text-xs font-medium text-gray-700">
                  Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@vilfresh.in"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
              >
                {busy ? "Sending..." : "Send Reset Link"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setForgotMode(false);
                  setError(null);
                }}
                className="w-full text-xs text-gray-500 hover:text-gray-900"
              >
                Back to Sign In
              </button>
            </form>
          ) : (
            <>
              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                className="w-full rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-medium text-gray-800 transition hover:bg-gray-50"
              >
                Continue with Google (Gmail)
              </button>

              <div className="flex items-center gap-3 text-xs text-gray-400">
                <div className="h-px flex-1 bg-gray-200" />
                <span>or</span>
                <div className="h-px flex-1 bg-gray-200" />
              </div>

              <form onSubmit={handleSignIn} className="space-y-3.5">
                <div>
                  <label className="mb-1 block text-xs font-medium text-gray-700">
                    Email
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="name@vilfresh.in"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="block text-xs font-medium text-gray-700">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setForgotMode(true);
                        setError(null);
                        setInfo(null);
                      }}
                      className="text-xs font-medium text-green-700 hover:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
                >
                  {busy ? "Signing in..." : "Sign In"}
                </button>
              </form>
            </>
          )}
        </div>
      )}

      {tab === "request" && (
        <form onSubmit={handleRequestAccess} className="space-y-3.5">
          <p className="text-xs text-gray-500">
            Submit your details for one-tap approval by a VilFresh Admin or
            Owner. You can also sign in directly with Google Gmail to submit
            automatically.
          </p>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              Full Name
            </label>
            <input
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Ramesh Kumar"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              Email Address
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="ramesh@gmail.com"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              Password
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              Phone (optional)
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Department
              </label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-xs focus:border-green-600 focus:outline-none"
              >
                {DEPARTMENTS.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Hub (optional)
              </label>
              <input
                value={hub}
                onChange={(e) => setHub(e.target.value)}
                placeholder="Coimbatore"
                className="w-full rounded-lg border border-gray-300 px-2.5 py-2 text-xs focus:border-green-600 focus:outline-none"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {busy ? "Submitting..." : "Submit for Approval"}
          </button>
        </form>
      )}

      {tab === "kiosk" && (
        <form onSubmit={handlePairKiosk} className="space-y-4">
          <p className="text-xs text-gray-500">
            Enter the 6-digit PIN generated by an Admin to lock this device into
            Face Kiosk mode.
          </p>
          <input
            required
            inputMode="numeric"
            maxLength={6}
            value={kioskPin}
            onChange={(e) =>
              setKioskPin(e.target.value.replace(/\D/g, "").slice(0, 6))
            }
            placeholder="000000"
            className="w-full rounded-lg border border-gray-300 px-4 py-3 text-center font-mono text-2xl font-semibold tracking-[0.35em] focus:border-green-600 focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy || kioskPin.length !== 6}
            className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {busy ? "Pairing..." : "Pair Kiosk Device"}
          </button>
        </form>
      )}
    </div>
  );
}
