"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Clock, MapPin, ShieldCheck } from "lucide-react";
import { EmployeeAvatar } from "@/components/EmployeeAvatar";
import {
  GuidedFaceEnrollment,
  type GuidedFaceEnrollmentResult,
} from "@/components/GuidedFaceEnrollment";
import { KolamWatermark, VilfreshBrandMark } from "@/components/VilfreshBrandMark";
import { useAuth } from "@/context/AuthContext";
import {
  resolveSingleAvatarUrl,
  uploadRequestAvatar,
} from "@/lib/avatarService";
import {
  pairKioskWithPin,
  sendPasswordResetEmail,
  signInWithEmailPassword,
  signInWithGoogleOAuth,
  signUpWithEmailPassword,
  submitAccountForApproval,
} from "@/lib/authService";
import { dispatchPushAlert } from "@/lib/pushService";
import { getIstGreeting } from "@/lib/timeUtils";
import { HUB_LOCATIONS } from "@/types/attendance";

type LoginTab = "signin" | "request" | "kiosk";

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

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

  useEffect(() => {
    if (typeof window === "undefined") return;
    const requested = new URLSearchParams(window.location.search).get("tab");
    if (requested === "request" || requested === "kiosk" || requested === "signin") {
      setTab(requested);
    }
  }, []);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [hub, setHub] = useState<string>(HUB_LOCATIONS[0]);
  const [kioskPin, setKioskPin] = useState("");
  const [forgotMode, setForgotMode] = useState(false);
  const [showEmailSignIn, setShowEmailSignIn] = useState(false);
  const [showEmailRegister, setShowEmailRegister] = useState(false);
  const [regStep, setRegStep] = useState<1 | 2>(1);
  const [showOptionalFields, setShowOptionalFields] = useState(false);
  const [requestScan, setRequestScan] =
    useState<GuidedFaceEnrollmentResult | null>(null);
  const [pendingScan, setPendingScan] =
    useState<GuidedFaceEnrollmentResult | null>(null);
  const [pendingAvatarUrl, setPendingAvatarUrl] = useState<string | null>(null);
  const [retakePendingScan, setRetakePendingScan] = useState(false);
  const [savingPendingScan, setSavingPendingScan] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (!pendingProfile?.requested_avatar_path) {
      setPendingAvatarUrl(null);
      return;
    }
    let active = true;
    void resolveSingleAvatarUrl(pendingProfile.requested_avatar_path).then(
      (url) => {
        if (active) setPendingAvatarUrl(url);
      }
    );
    return () => {
      active = false;
    };
  }, [pendingProfile?.requested_avatar_path]);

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
      const msg =
        err instanceof Error ? err.message : "Invalid email or password.";
      if (msg.toLowerCase().includes("invalid login credentials")) {
        setError(
          "Invalid email or password. If you signed up with Google or forgot your password, tap Continue with Google above or use Forgot password."
        );
      } else {
        setError(msg);
      }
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
        hub,
      });

      if (res.session) {
        let avatarPath: string | null = null;
        if (requestScan) {
          avatarPath = await uploadRequestAvatar(
            res.session.user.id,
            requestScan.avatarBlob,
            requestScan.avatarMimeType,
            requestScan.avatarExt
          );
        }

        await submitAccountForApproval({
          full_name: fullName,
          phone,
          hub,
          avatar_path: avatarPath,
          face_descriptors: requestScan?.descriptors ?? null,
        });
        void dispatchPushAlert({
          eventType: "account_request",
          title: "New Account Approval Request",
          body: `${fullName.trim()} (${email.trim()}) requested access to VilFresh${
            requestScan ? " (with face scan & photo)" : ""
          }.`,
          url: "/accounts",
        });
        setRequestScan(null);
        await refreshAuth();
        return;
      }

      const hadScan = Boolean(requestScan);
      setRequestScan(null);
      setRegStep(1);
      setInfo(
        hadScan
          ? `Verification link sent to ${email.trim()}. Open the link in your inbox, then sign in here — you'll be prompted to complete your face scan on the Approval Pending screen (scans cannot be attached before email verification).`
          : `Verification link sent to ${email.trim()}. Confirm it in your inbox, then sign in to complete your approval request.`
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not submit account request. Please try again.";
      if (msg.toLowerCase().includes("already registered")) {
        setError(
          "This email already has an account — tap Continue with Google or Sign In instead."
        );
      } else {
        setError(msg);
      }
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

  const handleSavePendingScan = async () => {
    if (!pendingProfile || !pendingScan) return;
    setSavingPendingScan(true);
    setError(null);
    setInfo(null);
    try {
      const avatarPath = await uploadRequestAvatar(
        pendingProfile.id,
        pendingScan.avatarBlob,
        pendingScan.avatarMimeType,
        pendingScan.avatarExt
      );
      await submitAccountForApproval({
        full_name: pendingProfile.full_name,
        phone: pendingProfile.requested_phone ?? undefined,
        department: pendingProfile.requested_department ?? undefined,
        hub: pendingProfile.requested_hub ?? undefined,
        avatar_path: avatarPath,
        face_descriptors: pendingScan.descriptors,
      });
      void dispatchPushAlert({
        eventType: "account_request",
        title: "Face Scan Added to Request",
        body: `${pendingProfile.full_name} uploaded their face scan & verification photo for 1-tap approval.`,
        url: "/accounts",
      });
      setPendingScan(null);
      setRetakePendingScan(false);
      setInfo("Face scan and verification photo saved.");
      await refreshAuth();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not save face scan. Please try again."
      );
    } finally {
      setSavingPendingScan(false);
    }
  };

  if (pendingProfile) {
    const hasSubmittedFace =
      Array.isArray(pendingProfile.requested_face_descriptors) &&
      pendingProfile.requested_face_descriptors.length > 0;
    const showEnrollment = !hasSubmittedFace || retakePendingScan;

    return (
      <div className="animate-vf-in mx-auto max-w-md py-8 sm:py-14">
        <div className="vf-card space-y-6 p-7 sm:p-8">
          <div className="space-y-2">
            <VilfreshBrandMark className="h-12 w-auto" />
            <p className="vf-eyebrow pt-1 text-gold">Approval Pending</p>
            <h1 className="font-display text-3xl font-medium text-ink">
              Request Submitted
            </h1>
            <p className="text-sm text-ink-soft">
              Your request is waiting for 1-tap approval from a VilFresh
              Administrator.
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

          <div className="flex items-center gap-3.5 rounded-xl bg-cream/70 p-4 text-sm">
            <EmployeeAvatar
              name={pendingProfile.full_name}
              src={pendingAvatarUrl}
              size="lg"
              ring={Boolean(pendingAvatarUrl)}
            />
            <div className="min-w-0">
              <p className="truncate font-semibold text-ink">
                {pendingProfile.full_name}
              </p>
              <p className="truncate text-xs text-ink-muted">
                {pendingProfile.email}
              </p>
              {(pendingProfile.requested_department ||
                pendingProfile.requested_hub) && (
                <p className="pt-0.5 text-xs text-moss">
                  {[
                    pendingProfile.requested_department,
                    pendingProfile.requested_hub,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
            </div>
          </div>

          {hasSubmittedFace && !retakePendingScan && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-moss/25 bg-forest/5 px-4 py-3 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-forest">
                <CheckCircle2 className="h-4 w-4 text-moss" />
                Face Scan &amp; Photo Submitted
              </span>
              <button
                type="button"
                onClick={() => {
                  setRetakePendingScan(true);
                  setPendingScan(null);
                  setInfo(null);
                  setError(null);
                }}
                className="font-semibold text-moss hover:underline"
              >
                Retake
              </button>
            </div>
          )}

          {showEnrollment && (
            <div className="space-y-3 rounded-2xl border border-line bg-cream/40 p-4">
              <div>
                <p className="vf-eyebrow">
                  {hasSubmittedFace
                    ? "Retake Face Scan"
                    : "Step 2 · Register Your Face"}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-muted">
                  A live portrait is sent privately to your admin to verify your
                  identity.
                </p>
              </div>
              <GuidedFaceEnrollment
                compact
                onComplete={(res) => setPendingScan(res)}
                onReset={() => setPendingScan(null)}
              />
              {pendingScan && (
                <button
                  type="button"
                  disabled={savingPendingScan}
                  onClick={() => void handleSavePendingScan()}
                  className="vf-btn-primary w-full"
                >
                  {savingPendingScan ? "Uploading..." : "Submit Face Scan"}
                </button>
              )}
              {hasSubmittedFace && (
                <button
                  type="button"
                  onClick={() => {
                    setRetakePendingScan(false);
                    setPendingScan(null);
                  }}
                  className="w-full text-xs font-medium text-ink-muted hover:text-ink"
                >
                  Cancel retake
                </button>
              )}
            </div>
          )}

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => void refreshAuth()}
              className="vf-btn-primary w-full"
            >
              Check Status
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              className="vf-btn-ghost w-full"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const greeting = getIstGreeting();

  return (
    <div className="animate-vf-in mx-auto grid max-w-5xl items-stretch gap-6 py-2 sm:py-6 lg:grid-cols-12">
      {/* Left Brand Editorial Panel (desktop) */}
      <aside className="relative hidden flex-col justify-between overflow-hidden rounded-[22px] bg-forest-deep p-10 text-cream lg:col-span-6 lg:flex">
        <KolamWatermark className="pointer-events-none absolute -bottom-16 -right-16 h-72 w-72 text-gold-light opacity-40" />
        <KolamWatermark className="pointer-events-none absolute -left-16 -top-16 h-56 w-56 text-sage opacity-25" />

        <div className="relative z-10 flex items-center gap-3.5">
          <VilfreshBrandMark onDark className="h-9 w-auto" />
          <p className="border-l border-white/20 pl-3.5 text-[10px] font-semibold uppercase tracking-[0.18em] text-gold-light">
            Laymen Agro Ventures
          </p>
        </div>

        <div className="relative z-10 space-y-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-gold-light">
            {greeting} · Employee Attendance Portal
          </p>
          <h2 className="font-display text-4xl font-medium leading-[1.1] tracking-tight text-white">
            Every hub &amp; route, accounted for before sunrise.
          </h2>
          <p className="max-w-md text-sm leading-relaxed text-cream/80">
            On-device face verification, offline-resilient hub kiosks, and live
            GPS field check-ins — crafted for VilFresh collection hubs and
            VillagePreneurs.
          </p>

          <div className="grid gap-3 pt-3 text-xs text-cream/90">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-gold-light">
                <ShieldCheck className="h-4 w-4" />
              </span>
              <span>Private on-device face matching &amp; liveness checks</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-gold-light">
                <Clock className="h-4 w-4" />
              </span>
              <span>Morning, evening &amp; overnight shift tracking in IST</span>
            </div>
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-gold-light">
                <MapPin className="h-4 w-4" />
              </span>
              <span>Live GPS-verified remote &amp; field check-ins</span>
            </div>
          </div>
        </div>

        <p className="relative z-10 text-xs text-cream/55">
          Good food. Good morning. Good life.
        </p>
      </aside>

      {/* Right Auth Card */}
      <section className="flex items-center lg:col-span-6">
        <div className="vf-card w-full space-y-6 p-6 sm:p-9">
          <div className="space-y-1.5">
            <p className="vf-eyebrow">{greeting}</p>
            <h1 className="font-display text-3xl font-medium tracking-tight text-ink">
              VilFresh Attendance
            </h1>
            <p className="text-sm text-ink-muted">
              Sign in, register your face, or pair a kiosk.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Authentication options"
            className="grid grid-cols-3 border-b border-line text-sm font-medium"
          >
            {(
              [
                ["signin", "Sign In"],
                ["request", "Register Face"],
                ["kiosk", "Pair Kiosk"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => {
                  setTab(key);
                  setRegStep(1);
                  setShowEmailSignIn(false);
                  setShowEmailRegister(false);
                  setError(null);
                  setInfo(null);
                }}
                className={`-mb-px min-h-[44px] whitespace-nowrap border-b-2 px-1 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss/30 sm:text-[13px] ${
                  tab === key
                    ? "border-forest text-forest"
                    : "border-transparent text-ink-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {(error || authError) && (
            <p
              role="alert"
              className="rounded-xl border border-danger/25 bg-red-50/70 px-3.5 py-2.5 text-xs font-medium text-danger"
            >
              {error || authError}
            </p>
          )}

          {info && (
            <p className="rounded-xl border border-moss/25 bg-cream/70 px-3.5 py-2.5 text-xs font-medium text-forest">
              {info}
            </p>
          )}

          {tab === "signin" && (
            <div className="space-y-4">
              {forgotMode ? (
                <form onSubmit={handleForgotPassword} className="space-y-4">
                  <p className="text-xs text-ink-soft">
                    Enter your registered email to receive a password reset
                    link.
                  </p>
                  <div>
                    <label
                      htmlFor="forgot-email"
                      className="mb-1.5 block text-xs font-semibold text-ink-soft"
                    >
                      Email
                    </label>
                    <input
                      id="forgot-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@vilfresh.in"
                      className="vf-input"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="vf-btn-primary w-full"
                  >
                    {busy ? "Sending..." : "Send Reset Link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotMode(false);
                      setError(null);
                    }}
                    className="min-h-[44px] w-full text-xs font-medium text-ink-muted hover:text-ink"
                  >
                    Back to Sign In
                  </button>
                </form>
              ) : (
                <>
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => void handleGoogleSignIn()}
                      className="vf-btn-primary min-h-[48px] w-full text-sm font-semibold"
                    >
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white">
                        <GoogleIcon />
                      </span>
                      <span>Continue with Google</span>
                      <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gold-light">
                        Recommended
                      </span>
                    </button>
                    <p className="text-center text-xs text-ink-muted">
                      Fastest way to sign in — no password needed.
                    </p>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-widest text-ink-muted">
                    <div className="h-px flex-1 bg-line" />
                    <span>or</span>
                    <div className="h-px flex-1 bg-line" />
                  </div>

                  {!showEmailSignIn ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowEmailSignIn(true);
                        setError(null);
                        setInfo(null);
                      }}
                      className="vf-btn-ghost min-h-[44px] w-full text-xs font-semibold text-ink-soft"
                    >
                      Use email &amp; password instead
                    </button>
                  ) : (
                    <form onSubmit={handleSignIn} className="space-y-4">
                      <div>
                        <label
                          htmlFor="signin-email"
                          className="mb-1.5 block text-xs font-semibold text-ink-soft"
                        >
                          Email
                        </label>
                        <input
                          id="signin-email"
                          type="email"
                          autoComplete="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@vilfresh.in"
                          className="vf-input"
                        />
                      </div>

                      <div>
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <label
                            htmlFor="signin-password"
                            className="text-xs font-semibold text-ink-soft"
                          >
                            Password
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setForgotMode(true);
                              setError(null);
                              setInfo(null);
                            }}
                            className="inline-flex min-h-[36px] items-center text-xs font-semibold text-moss hover:underline"
                          >
                            Forgot password?
                          </button>
                        </div>
                        <input
                          id="signin-password"
                          type="password"
                          autoComplete="current-password"
                          required
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          placeholder="••••••••"
                          className="vf-input"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="vf-btn-ghost min-h-[44px] w-full text-sm font-semibold"
                      >
                        {busy ? "Signing in..." : "Sign In with Email"}
                      </button>
                    </form>
                  )}
                </>
              )}
            </div>
          )}

          {tab === "request" && (
            <form onSubmit={handleRequestAccess} className="space-y-4">
              {/* Minimal 2-Step Indicator */}
              <div className="flex items-center gap-2 text-[11px] font-semibold">
                <span
                  className={`rounded-full px-3 py-1 transition ${
                    regStep === 1
                      ? "bg-forest text-white"
                      : "bg-forest/10 text-forest"
                  }`}
                >
                  1. Your Details
                </span>
                <span className="h-px flex-1 bg-line" aria-hidden="true" />
                <span
                  className={`rounded-full px-3 py-1 transition ${
                    regStep === 2
                      ? "bg-forest text-white"
                      : "bg-cream text-ink-muted"
                  }`}
                >
                  2. Scan Face
                </span>
              </div>

              {regStep === 1 ? (
                <div className="space-y-3.5">
                  <div className="space-y-2">
                    <button
                      type="button"
                      onClick={() => void handleGoogleSignIn()}
                      className="vf-btn-primary min-h-[48px] w-full text-sm font-semibold"
                    >
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-white">
                        <GoogleIcon />
                      </span>
                      <span>Continue with Google</span>
                      <span className="rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-gold-light">
                        Recommended
                      </span>
                    </button>
                    <p className="text-center text-xs text-ink-muted">
                      No password needed — takes you straight to Face Scan.
                    </p>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] font-medium uppercase tracking-widest text-ink-muted">
                    <div className="h-px flex-1 bg-line" />
                    <span>or</span>
                    <div className="h-px flex-1 bg-line" />
                  </div>

                  {!showEmailRegister ? (
                    <button
                      type="button"
                      onClick={() => {
                        setShowEmailRegister(true);
                        setError(null);
                        setInfo(null);
                      }}
                      className="vf-btn-ghost min-h-[44px] w-full text-xs font-semibold text-ink-soft"
                    >
                      Don&apos;t have Google? Register with email
                    </button>
                  ) : (
                    <div className="space-y-3.5">
                      <div>
                        <label
                          htmlFor="req-fullname"
                          className="mb-1 block text-xs font-semibold text-ink-soft"
                        >
                          Full Name
                        </label>
                        <input
                          id="req-fullname"
                          required
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          placeholder="Ramesh Kumar"
                          className="vf-input"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="req-email"
                          className="mb-1 block text-xs font-semibold text-ink-soft"
                        >
                          Email Address
                        </label>
                        <input
                          id="req-email"
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="ramesh@gmail.com"
                          className="vf-input"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="req-password"
                          className="mb-1 block text-xs font-semibold text-ink-soft"
                        >
                          Password
                        </label>
                        <input
                          id="req-password"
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
                        type="button"
                        onClick={() => setShowOptionalFields((prev) => !prev)}
                        className="text-xs font-semibold text-moss hover:underline"
                      >
                        {showOptionalFields
                          ? "Hide optional details"
                          : "Add phone or hub (optional)"}
                      </button>

                      {showOptionalFields && (
                        <div className="grid gap-3 rounded-xl border border-line bg-cream/40 p-3.5 sm:grid-cols-2">
                          <div>
                            <label
                              htmlFor="req-phone"
                              className="mb-1 block text-xs font-semibold text-ink-soft"
                            >
                              Phone
                            </label>
                            <input
                              id="req-phone"
                              type="tel"
                              value={phone}
                              onChange={(e) => setPhone(e.target.value)}
                              placeholder="+91 98765 43210"
                              className="vf-input"
                            />
                          </div>
                          <div>
                            <label
                              htmlFor="req-hub"
                              className="mb-1 block text-xs font-semibold text-ink-soft"
                            >
                              Hub Location
                            </label>
                            <select
                              id="req-hub"
                              value={hub}
                              onChange={(e) => setHub(e.target.value)}
                              className="vf-input"
                            >
                              {HUB_LOCATIONS.map((h) => (
                                <option key={h} value={h}>
                                  {h}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setError(null);
                          if (!fullName.trim()) {
                            setError("Please enter your full name.");
                            return;
                          }
                          if (
                            !email.trim() ||
                            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
                          ) {
                            setError("Please enter a valid email address.");
                            return;
                          }
                          if (password.length < 6) {
                            setError("Password must be at least 6 characters.");
                            return;
                          }
                          setRegStep(2);
                        }}
                        className="vf-btn-ghost min-h-[44px] w-full text-sm font-semibold"
                      >
                        Next: Scan Face →
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2 rounded-2xl border border-line bg-cream/40 p-4">
                    <div>
                      <p className="text-xs font-semibold text-ink">
                        {requestScan
                          ? "Face scan & photo ready (4/4)"
                          : "Look at the camera to register your face"}
                      </p>
                      <p className="mt-0.5 text-[11px] text-ink-muted">
                        Your live portrait is sent privately to your admin for
                        1-tap approval.
                      </p>
                    </div>
                    <GuidedFaceEnrollment
                      compact
                      onComplete={(res) => setRequestScan(res)}
                      onReset={() => setRequestScan(null)}
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={busy}
                    className="vf-btn-primary w-full"
                  >
                    {busy ? "Submitting..." : "Submit Registration"}
                  </button>

                  <div className="flex items-center justify-between text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setRegStep(1);
                        setError(null);
                      }}
                      className="font-semibold text-ink-soft hover:text-ink"
                    >
                      ← Back
                    </button>
                    {!requestScan && (
                      <button
                        type="submit"
                        disabled={busy}
                        className="font-medium text-ink-muted hover:text-ink hover:underline"
                      >
                        Skip scan for now
                      </button>
                    )}
                  </div>
                </div>
              )}
            </form>
          )}

          {tab === "kiosk" && (
            <form onSubmit={handlePairKiosk} className="space-y-4">
              <p className="text-xs leading-relaxed text-ink-soft">
                Enter the single-use 6-digit pairing PIN generated by an Owner
                or Administrator under <strong>Kiosks</strong>.
              </p>
              <div>
                <label
                  htmlFor="kiosk-pin-input"
                  className="mb-1.5 block text-xs font-semibold text-ink-soft"
                >
                  6-Digit Pairing PIN
                </label>
                <input
                  id="kiosk-pin-input"
                  required
                  inputMode="numeric"
                  maxLength={6}
                  value={kioskPin}
                  onChange={(e) =>
                    setKioskPin(e.target.value.replace(/\D/g, "").slice(0, 6))
                  }
                  placeholder="000000"
                  className="vf-input text-center font-mono text-2xl font-semibold tracking-[0.35em]"
                />
              </div>
              <button
                type="submit"
                disabled={busy || kioskPin.length !== 6}
                className="vf-btn-primary w-full"
              >
                {busy ? "Pairing..." : "Pair Kiosk Device"}
              </button>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
