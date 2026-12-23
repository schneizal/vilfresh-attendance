"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { updateUserPassword } from "@/lib/authService";

export default function ResetPasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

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

  return (
    <div className="mx-auto max-w-sm space-y-6 py-10">
      <div className="space-y-2">
        <img
          src="/vilfresh-logo.png"
          alt="VilFresh"
          className="h-14 w-auto object-contain"
        />
        <h1 className="text-2xl font-bold text-gray-900">Set New Password</h1>
        <p className="text-sm text-gray-500">
          Choose a new password for your VilFresh Attendance account.
        </p>
      </div>

      {error && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {error}
        </p>
      )}

      {done ? (
        <div className="space-y-3 border-l-2 border-green-600 pl-3">
          <p className="text-sm font-medium text-green-800">
            Password updated successfully. Redirecting to Sign In...
          </p>
          <Link
            href="/login"
            className="text-xs font-medium text-green-700 hover:underline"
          >
            Go to Sign In
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              New Password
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
              Confirm New Password
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {busy ? "Updating..." : "Update Password"}
          </button>

          <Link
            href="/login"
            className="block text-center text-xs text-gray-500 hover:text-gray-900"
          >
            Back to Sign In
          </Link>
        </form>
      )}
    </div>
  );
}
