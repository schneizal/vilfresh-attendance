"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  bootstrapOwnerProfile,
  signInWithEmailPassword,
  signInWithGoogleOAuth,
  signOutAuth,
  signUpWithEmailPassword,
} from "@/lib/authService";

export default function FirstVisitOwnerSetupPage() {
  const router = useRouter();
  const { loading, hasOwner, authUser, refreshAuth } = useAuth();
  const bootstrappingRef = useRef(false);

  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (hasOwner) {
      router.replace("/login");
      return;
    }
    if (!authUser || bootstrappingRef.current) return;

    bootstrappingRef.current = true;
    (async () => {
      try {
        // Respect server-side INITIAL_OWNER_EMAIL lock on Google OAuth too
        if (authUser.email) {
          const checkRes = await fetch("/api/setup/check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: authUser.email }),
          });
          const checkData = (await checkRes.json()) as {
            allowed?: boolean;
            error?: string;
          };
          if (!checkRes.ok || !checkData.allowed) {
            await signOutAuth();
            setError(
              checkData.error ||
                "This Google account is not authorized to claim the Owner role."
            );
            bootstrappingRef.current = false;
            return;
          }
        }

        const name =
          authUser.fullName ||
          authUser.email?.split("@")[0] ||
          "VilFresh Owner";
        await bootstrapOwnerProfile(name);
        await refreshAuth();
        router.replace("/accounts");
      } catch (err) {
        bootstrappingRef.current = false;
        setError(
          err instanceof Error ? err.message : "Could not finalize Owner setup."
        );
      }
    })();
  }, [authUser, hasOwner, loading, refreshAuth, router]);

  const handleCreateOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setInfo(null);

    try {
      // Verify server-side INITIAL_OWNER_EMAIL lock (prevents first-visit hijacking)
      const checkRes = await fetch("/api/setup/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const checkData = (await checkRes.json()) as {
        allowed?: boolean;
        error?: string;
      };
      if (!checkRes.ok || !checkData.allowed) {
        setError(
          checkData.error ||
            "This email is not authorized to claim the Owner account."
        );
        return;
      }

      const signUpData = await signUpWithEmailPassword(email, password, fullName);
      if (signUpData.session) {
        await bootstrapOwnerProfile(fullName);
        await refreshAuth();
        router.replace("/accounts");
        return;
      }

      try {
        await signInWithEmailPassword(email, password);
        await bootstrapOwnerProfile(fullName);
        await refreshAuth();
        router.replace("/accounts");
        return;
      } catch {
        setInfo(
          "Verification email sent. Confirm the link in your inbox, then sign in to activate the Owner account."
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Owner setup failed.";
      if (msg.toLowerCase().includes("already registered")) {
        try {
          await signInWithEmailPassword(email, password);
          await bootstrapOwnerProfile(fullName);
          await refreshAuth();
          router.replace("/accounts");
          return;
        } catch (signInErr) {
          setError(signInErr instanceof Error ? signInErr.message : msg);
        }
      } else {
        setError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleOwnerSetup = async () => {
    setError(null);
    try {
      await signInWithGoogleOAuth("/setup");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Google Sign-In is not enabled yet."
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

  return (
    <div className="mx-auto max-w-sm space-y-6 py-10">
      <div className="space-y-2">
        <img
          src="/vilfresh-logo.png"
          alt="VilFresh"
          className="h-14 w-auto object-contain"
        />
        <p className="pt-1 text-xs font-semibold uppercase tracking-wider text-green-700">
          First-Time Setup
        </p>
        <h1 className="text-2xl font-bold text-gray-900">
          Set up Owner Account
        </h1>
        <p className="text-sm text-gray-500">
          Create the main VilFresh Owner account. This page locks permanently
          once setup is complete.
        </p>
      </div>

      {error && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {error}
        </p>
      )}

      {info && (
        <p className="border-l-2 border-green-600 pl-3 text-xs text-green-800">
          {info}
        </p>
      )}

      <button
        type="button"
        onClick={() => void handleGoogleOwnerSetup()}
        className="w-full rounded-lg border border-gray-300 bg-white py-2.5 text-sm font-medium text-gray-800 transition hover:bg-gray-50"
      >
        Continue with Google (Gmail)
      </button>

      <div className="flex items-center gap-3 text-xs text-gray-400">
        <div className="h-px flex-1 bg-gray-200" />
        <span>or</span>
        <div className="h-px flex-1 bg-gray-200" />
      </div>

      <form onSubmit={handleCreateOwner} className="space-y-4">
        <div>
          <label className="mb-1 block text-xs font-medium text-gray-700">
            Full Name
          </label>
          <input
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            placeholder="Owner name"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-gray-700">
            Gmail Address
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="owner@gmail.com"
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

        <button
          type="submit"
          disabled={submitting}
          className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white transition hover:bg-green-700 disabled:opacity-50"
        >
          {submitting ? "Creating..." : "Create Owner Account"}
        </button>
      </form>
    </div>
  );
}
