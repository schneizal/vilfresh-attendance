"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PageLoader } from "@/components/PageLoader";
import { VilfreshBrandMark } from "@/components/VilfreshBrandMark";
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
    setSubmitting(true);
    setError(null);
    try {
      await signInWithGoogleOAuth("/setup");
    } catch (err) {
      setSubmitting(false);
      setError(
        err instanceof Error
          ? err.message
          : "Google Sign-In is not enabled yet."
      );
    }
  };

  if (loading) {
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in mx-auto max-w-md py-6 sm:py-12">
      <div className="vf-card space-y-6 p-7 sm:p-9">
        <div className="space-y-2">
          <VilfreshBrandMark className="h-12 w-auto" />
          <p className="vf-eyebrow pt-1 text-gold">First-Time Setup</p>
          <h1 className="font-display text-3xl font-medium text-ink">
            Owner Setup
          </h1>
          <p className="text-sm text-ink-muted">
            Create the primary VilFresh Owner account. This page locks
            permanently once completed.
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

        {info && (
          <p className="rounded-xl border border-moss/25 bg-cream/70 px-3.5 py-2.5 text-xs font-medium text-forest">
            {info}
          </p>
        )}

        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleGoogleOwnerSetup()}
          className="vf-btn-ghost min-h-[44px] w-full text-sm font-semibold disabled:opacity-50"
        >
          Continue with Google
        </button>

        <div className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-widest text-ink-muted">
          <div className="h-px flex-1 bg-line" />
          <span>or</span>
          <div className="h-px flex-1 bg-line" />
        </div>

        <form onSubmit={handleCreateOwner} className="space-y-4">
          <div>
            <label
              htmlFor="owner-name"
              className="mb-1.5 block text-xs font-semibold text-ink-soft"
            >
              Full Name
            </label>
            <input
              id="owner-name"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Owner name"
              className="vf-input"
            />
          </div>

          <div>
            <label
              htmlFor="owner-email"
              className="mb-1.5 block text-xs font-semibold text-ink-soft"
            >
              Email
            </label>
            <input
              id="owner-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="owner@gmail.com"
              className="vf-input"
            />
          </div>

          <div>
            <label
              htmlFor="owner-password"
              className="mb-1.5 block text-xs font-semibold text-ink-soft"
            >
              Password
            </label>
            <input
              id="owner-password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
              className="vf-input"
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="vf-btn-primary w-full"
          >
            {submitting ? "Creating..." : "Create Owner Account"}
          </button>
        </form>
      </div>
    </div>
  );
}
