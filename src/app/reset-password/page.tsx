"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PageLoader } from "@/components/PageLoader";
import { VilfreshBrandMark } from "@/components/VilfreshBrandMark";
import { signOutAuth, updateUserPassword } from "@/lib/authService";
import { getSupabaseClient } from "@/lib/supabase";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [checkingSession, setCheckingSession] = useState(true);
  const [hasRecoverySession, setHasRecoverySession] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      setCheckingSession(false);
      return;
    }

    let active = true;
    const urlParams =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search)
        : null;
    const hasRecoveryHint =
      typeof window !== "undefined" &&
      (window.location.hash.includes("type=recovery") ||
        urlParams?.get("type") === "recovery" ||
        Boolean(urlParams?.get("code")));

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (!active) return;
      if (event === "PASSWORD_RECOVERY") {
        setHasRecoverySession(true);
        setCheckingSession(false);
      }
    });

    // Only keep loading while Supabase exchanges a recovery link; never treat an
    // unrelated active session on a shared device as a password-recovery session.
    const fallbackTimer = window.setTimeout(() => {
      if (!active) return;
      setCheckingSession(false);
    }, hasRecoveryHint ? 2500 : 300);

    return () => {
      active = false;
      window.clearTimeout(fallbackTimer);
      subscription.unsubscribe();
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 6) {
      setError("Password must be at least 6 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    setBusy(true);
    try {
      await updateUserPassword(password);
      try {
        await signOutAuth();
      } catch {
        // Non-fatal: still redirect to login
      }
      setDone(true);
      window.setTimeout(() => router.replace("/login"), 1600);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not update password. Open the reset link from your email again."
      );
    } finally {
      setBusy(false);
    }
  };

  if (checkingSession) {
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in mx-auto max-w-md py-6 sm:py-14">
      <div className="vf-card space-y-6 p-7 sm:p-9">
        <div className="space-y-1.5">
          <VilfreshBrandMark className="h-12 w-auto" />
          <p className="vf-eyebrow pt-1">Account Recovery</p>
          <h1 className="font-display text-3xl font-medium text-ink">
            Set New Password
          </h1>
          <p className="text-sm text-ink-muted">
            {hasRecoverySession
              ? "Choose a secure new password for your VilFresh account."
              : "This page requires a valid password reset link from your email."}
          </p>
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-xl border border-danger/25 bg-red-50/70 px-3.5 py-2.5 text-xs font-medium text-danger"
          >
            {error}
          </p>
        )}

        {done ? (
          <div className="space-y-3 rounded-xl border border-moss/25 bg-cream/70 p-4">
            <p className="text-sm font-medium text-forest">
              Password updated successfully. Redirecting to Sign In...
            </p>
            <Link
              href="/login"
              className="text-xs font-semibold text-moss hover:underline"
            >
              Go to Sign In
            </Link>
          </div>
        ) : !hasRecoverySession ? (
          <div className="space-y-4">
            <p className="rounded-xl bg-cream/70 p-4 text-xs leading-relaxed text-ink-soft">
              Your reset link may have expired or was already used. Return to
              Sign In and select <strong>Forgot password?</strong> to request a
              fresh link.
            </p>
            <Link href="/login" className="vf-btn-primary w-full">
              Return to Sign In
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="reset-new-password"
                className="mb-1.5 block text-xs font-semibold text-ink-soft"
              >
                New Password
              </label>
              <input
                id="reset-new-password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="vf-input"
              />
            </div>

            <div>
              <label
                htmlFor="reset-confirm-password"
                className="mb-1.5 block text-xs font-semibold text-ink-soft"
              >
                Confirm New Password
              </label>
              <input
                id="reset-confirm-password"
                type="password"
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className="vf-input"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="vf-btn-primary w-full"
            >
              {busy ? "Updating..." : "Update Password"}
            </button>

            <Link
              href="/login"
              className="flex min-h-[44px] items-center justify-center text-xs font-medium text-ink-muted hover:text-ink"
            >
              Back to Sign In
            </Link>
          </form>
        )}
      </div>
    </div>
  );
}
