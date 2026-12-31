"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  Languages,
  Loader2,
  MapPin,
  ScanFace,
  SunMedium,
  Video,
  WifiOff,
} from "lucide-react";
import { PageLoader } from "@/components/PageLoader";
import {
  PermissionHelpCard,
  type PermissionProblemReason,
} from "@/components/PermissionHelpCard";
import {
  playSuccessChime,
  SuccessTickOverlay,
} from "@/components/SuccessTickOverlay";
import { useAuth } from "@/context/AuthContext";
import { useCameraDevices } from "@/hooks/useCameraDevices";
import {
  clearFailedOfflineQueue,
  getFailedOfflineQueue,
  getOfflineQueue,
  listEmployees,
  listKioskEmployees,
  recordFaceAttendance,
  recordKioskAttendanceViaRpc,
  syncOfflineKioskQueue,
} from "@/lib/attendanceService";
import { sendKioskHeartbeat } from "@/lib/authService";
import {
  captureVerifiedFaceBurst,
  detectSingleFaceDescriptor,
  estimateVideoBrightness,
  loadFaceModels,
  matchEmployeeFace,
  warmupFaceModels,
} from "@/lib/faceRecognition";
import {
  captureCurrentLocation,
  type GeoLocationData,
} from "@/lib/locationService";
import type { Employee } from "@/types/attendance";

interface StatusMessage {
  kind: "success" | "neutral" | "error";
  title: string;
  subtitle?: string;
}

const COPY = {
  en: {
    subtitle: "Look at the camera to check in or out.",
    looking: "Looking for a face...",
    lookingSub: "Face the camera clearly inside the frame.",
    blink: "Blink or turn slightly",
    notMatched: "Face not recognized",
    notMatchedHint: "Move slightly closer or face the light.",
    notMatchedSub: "Adjust lighting or ask an Admin to re-scan your face.",
    ambiguous: "Multiple close matches",
    ambiguousSub: "Step closer alone in front of the camera and retry.",
    lowLight: "Low light detected — face the light for faster matching.",
    scanNow: "Scan Now",
    verifying: "Verifying...",
    autoOn: "Auto-Scan On",
    autoOff: "Auto-Scan Off",
    checkedIn: "Checked In",
    checkedOut: "Checked Out",
  },
  ta: {
    subtitle: "உள்ளே / வெளியே பதிவு செய்ய கேமராவைப் பார்க்கவும்.",
    looking: "முகத்தைத் தேடுகிறது...",
    lookingSub: "கேமராவின் நடுவில் தெளிவாக நிற்கவும்.",
    blink: "கண் சிமிட்டவும் அல்லது லேசாக அசையவும்",
    notMatched: "முகம் அடையாளம் காணப்படவில்லை",
    notMatchedHint: "அருகில் வரவும் அல்லது வெளிச்சத்தை நோக்கி நிற்கவும்.",
    notMatchedSub: "வெளிச்சத்தைச் சரிசெய்யவும் அல்லது நிர்வாகியை அணுகவும்.",
    ambiguous: "ஒன்றுக்கு மேற்பட்ட முகங்கள் பொருந்துகின்றன",
    ambiguousSub: "தனியாகக் கேமரா அருகில் நின்று மீண்டும் முயற்சிக்கவும்.",
    lowLight: "வெளிச்சம் குறைவாக உள்ளது — வெளிச்சத்தை நோக்கி நிற்கவும்.",
    scanNow: "ஸ்கேன் செய்க",
    verifying: "சரிபார்க்கிறது...",
    autoOn: "தானியங்கி ஆன்",
    autoOff: "தானியங்கி ஆஃப்",
    checkedIn: "உள்ளே பதிவு",
    checkedOut: "வெளியே பதிவு",
  },
} as const;

export default function KioskPage() {
  const router = useRouter();
  const { loading: authLoading, profile, kioskSession, setKioskSession } =
    useAuth();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastScanRef = useRef<number>(0);
  const scanningRef = useRef<boolean>(false);
  const timeoutStreakRef = useRef<number>(0);
  const unmatchedStreakRef = useRef<number>(0);

  const { devices, selectedDeviceId, setSelectedDeviceId, refreshDevices } =
    useCameraDevices();

  const [lang, setLang] = useState<"en" | "ta">("en");
  const [clockText, setClockText] = useState("");
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [initAttempt, setInitAttempt] = useState(0);
  const [cameraRetryTick, setCameraRetryTick] = useState(0);
  const [lowLight, setLowLight] = useState(false);
  const [autoScan, setAutoScan] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [offlineCount, setOfflineCount] = useState(0);
  const [failedCount, setFailedCount] = useState(0);
  const [statusMsg, setStatusMsg] = useState<StatusMessage | null>(null);
  const [successTick, setSuccessTick] = useState<{
    title: string;
    subtitle: string;
  } | null>(null);
  const [initError, setInitError] = useState<string | null>(null);
  const [cameraError, setCameraError] = useState<{
    reason: PermissionProblemReason;
    message: string;
  } | null>(null);
  const [location, setLocation] = useState<GeoLocationData | null>(null);
  const [locationStatus, setLocationStatus] = useState<string>("Locating...");

  const t = COPY[lang];

  const isAuthorized =
    Boolean(kioskSession) ||
    profile?.role === "owner" ||
    profile?.role === "admin";

  // Live IST clock for terminal header
  useEffect(() => {
    const updateClock = () => {
      setClockText(
        new Intl.DateTimeFormat("en-IN", {
          timeZone: "Asia/Kolkata",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }).format(new Date())
      );
    };
    updateClock();
    const id = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(id);
  }, []);

  const refreshLocation = useCallback(async () => {
    setLocationStatus("Detecting GPS...");
    try {
      const loc = await captureCurrentLocation({
        kioskToken: kioskSession?.device_token ?? null,
      });
      setLocation(loc);
      setLocationStatus(loc.label);
    } catch {
      setLocation(null);
      setLocationStatus("Location unavailable");
    }
  }, [kioskSession?.device_token]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(
    async (deviceId: string, isCancelled: () => boolean) => {
      stopCamera();
      setCameraError(null);
      try {
        const videoConstraints: MediaTrackConstraints = deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 640 },
              height: { ideal: 480 },
            }
          : {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 480 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (isCancelled()) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            if (!isCancelled()) {
              setCameraReady(false);
              window.setTimeout(() => setCameraRetryTick((n) => n + 1), 1500);
            }
          };
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          if (!isCancelled()) {
            setCameraReady(true);
            void refreshDevices();
          }
        }
      } catch (err) {
        if (isCancelled()) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (
          deviceId &&
          err instanceof DOMException &&
          (err.name === "OverconstrainedError" || err.name === "NotFoundError")
        ) {
          setSelectedDeviceId("");
          return;
        }
        const isDenied =
          err instanceof DOMException &&
          (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
        setCameraError({
          reason: isDenied ? "denied" : "unavailable",
          message: isDenied
            ? "Camera permission is blocked on this kiosk. Follow the steps below to turn it on."
            : "Camera could not start. Check that the camera is plugged in and not used by another app.",
        });
      }
    },
    [refreshDevices, setSelectedDeviceId, stopCamera]
  );

  // Track online/offline & auto-sync queued check-ins
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);
    setOfflineCount(getOfflineQueue().length);
    setFailedCount(getFailedOfflineQueue().length);

    const handleOnline = async () => {
      setIsOnline(true);
      try {
        const refreshed = kioskSession
          ? await listKioskEmployees(kioskSession.device_token)
          : await listEmployees();
        setEmployees(refreshed);
      } catch {
        // Non-fatal
      }
      if (kioskSession) {
        const res = await syncOfflineKioskQueue(kioskSession.device_token);
        setOfflineCount(res.remaining);
        setFailedCount(res.failed);
        if (res.synced > 0) {
          setStatusMsg({
            kind: "success",
            title: `Synced ${res.synced} offline check-in${res.synced === 1 ? "" : "s"} to cloud`,
          });
        }
      }
    };

    const handleOffline = () => setIsOnline(false);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [kioskSession]);

  useEffect(() => {
    if (authLoading) return;
    if (!isAuthorized) {
      router.replace("/login");
    }
  }, [authLoading, isAuthorized, router]);

  useEffect(() => {
    if (!isAuthorized) return;
    void refreshLocation();
  }, [isAuthorized, refreshLocation]);

  // Retry GPS periodically if initial lookup failed
  useEffect(() => {
    if (!isAuthorized || location) return;
    const retry = window.setInterval(() => {
      if (navigator.onLine) void refreshLocation();
    }, 30000);
    return () => window.clearInterval(retry);
  }, [isAuthorized, location, refreshLocation]);

  useEffect(() => {
    if (authLoading || !isAuthorized) return;
    let active = true;
    setInitError(null);

    const loadEmps = async () => {
      try {
        const loadedEmployees = kioskSession
          ? await listKioskEmployees(kioskSession.device_token)
          : await listEmployees();
        if (!active) return;
        setEmployees(loadedEmployees);

        if (kioskSession && navigator.onLine && getOfflineQueue().length > 0) {
          const syncRes = await syncOfflineKioskQueue(kioskSession.device_token);
          if (active) {
            setOfflineCount(syncRes.remaining);
            setFailedCount(syncRes.failed);
          }
        }
      } catch (err) {
        if (!active) return;
        setInitError(
          err instanceof Error ? err.message : "Failed to load employees."
        );
      }
    };

    const loadModels = async () => {
      try {
        await loadFaceModels();
        if (!active) return;
        setModelsReady(true);
        void warmupFaceModels();
      } catch (err) {
        if (!active) return;
        setInitError(
          err instanceof Error
            ? err.message
            : "Failed to load offline AI models."
        );
      }
    };

    void loadModels();
    void loadEmps();

    return () => {
      active = false;
    };
  }, [authLoading, initAttempt, isAuthorized, kioskSession]);

  // Keep screen awake
  useEffect(() => {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let wakeLock: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = async () => {
      try {
        if (document.visibilityState !== "visible" || disposed) return;
        wakeLock = await navigator.wakeLock.request("screen");
      } catch {
        // Ignore restrictions
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") void acquire();
    };

    void acquire();
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibility);
      void wakeLock?.release().catch(() => {});
    };
  }, []);

  // Periodic employee sync (every 2 min + on focus) & 2-min heartbeat
  useEffect(() => {
    if (authLoading || !isAuthorized) return;
    let lastRefreshAt = Date.now();
    const syncEmployees = async () => {
      if (!navigator.onLine) return;
      lastRefreshAt = Date.now();
      try {
        const refreshed = kioskSession
          ? await listKioskEmployees(kioskSession.device_token)
          : await listEmployees();
        setEmployees(refreshed);
      } catch {
        // Silent
      }
    };
    const interval = window.setInterval(() => void syncEmployees(), 2 * 60 * 1000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRefreshAt > 45_000) {
        void syncEmployees();
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [authLoading, isAuthorized, kioskSession]);

  useEffect(() => {
    if (!kioskSession) return;
    const ping = async () => {
      if (!navigator.onLine) return;
      const active = await sendKioskHeartbeat(kioskSession.device_token);
      if (!active) {
        setKioskSession(null);
        router.replace("/login");
      }
    };
    void ping();
    const interval = window.setInterval(() => void ping(), 2 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [kioskSession, router, setKioskSession]);

  useEffect(() => {
    if (authLoading || !isAuthorized) return;
    let cancelled = false;
    void startCamera(selectedDeviceId, () => cancelled);
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [authLoading, cameraRetryTick, isAuthorized, selectedDeviceId, startCamera, stopCamera]);

  // Recover camera stream cleanly when tablet/browser returns to foreground
  useEffect(() => {
    if (!isAuthorized) return;
    const handleVisible = () => {
      if (document.visibilityState !== "visible") return;
      const tracks = streamRef.current?.getVideoTracks() ?? [];
      const hasLiveTrack = tracks.some((tr) => tr.readyState === "live");
      if (!hasLiveTrack) {
        setCameraRetryTick((n) => n + 1);
      }
    };
    document.addEventListener("visibilitychange", handleVisible);
    return () => document.removeEventListener("visibilitychange", handleVisible);
  }, [isAuthorized]);

  const runScan = useCallback(async () => {
    if (!videoRef.current || !cameraReady || !modelsReady || scanningRef.current)
      return;
    const enrolledWithFace = employees.filter(
      (e) => e.face_descriptors && e.face_descriptors.length > 0
    );
    if (enrolledWithFace.length === 0) {
      setStatusMsg({
        kind: "neutral",
        title: "No face profiles registered yet",
        subtitle: "Register employees first before scanning attendance.",
      });
      return;
    }

    scanningRef.current = true;
    setScanning(true);
    try {
      const luma = estimateVideoBrightness(videoRef.current);
      setLowLight(luma < 52);

      const burst = await captureVerifiedFaceBurst(videoRef.current, {
        maxFrames: 6,
        intervalMs: 220,
      });

      if (burst.status === "timeout") {
        timeoutStreakRef.current += 1;
        setStatusMsg({
          kind: "neutral",
          title: "Camera busy — retrying...",
          subtitle: "Hold steady while the scanner refreshes.",
        });
        if (timeoutStreakRef.current >= 2) {
          timeoutStreakRef.current = 0;
          setCameraRetryTick((n) => n + 1);
        }
        return;
      }

      timeoutStreakRef.current = 0;

      if (burst.status === "no_face" || burst.status === "lost_face") {
        lastScanRef.current = Date.now() + 2000;
        setStatusMsg({
          kind: "neutral",
          title: t.looking,
          subtitle: t.lookingSub,
        });
        return;
      }

      if (burst.status === "liveness_failed") {
        lastScanRef.current = Date.now() + 2500;
        setStatusMsg({
          kind: "neutral",
          title: t.blink,
          subtitle: burst.reason,
        });
        return;
      }

      const match = matchEmployeeFace(burst.sample.descriptor, enrolledWithFace);
      if (match.ambiguous) {
        setStatusMsg({
          kind: "neutral",
          title: t.ambiguous,
          subtitle: t.ambiguousSub,
        });
        return;
      }
      if (!match.matched || !match.employee) {
        unmatchedStreakRef.current += 1;
        setStatusMsg({
          kind: "neutral",
          title: t.notMatched,
          subtitle:
            unmatchedStreakRef.current >= 2 ? t.notMatchedSub : t.notMatchedHint,
        });
        return;
      }

      unmatchedStreakRef.current = 0;

      const result = kioskSession
        ? await recordKioskAttendanceViaRpc(
            kioskSession.device_token,
            match.employee,
            match.confidence,
            location
          )
        : await recordFaceAttendance(
            match.employee,
            match.confidence,
            location
          );

      setOfflineCount(getOfflineQueue().length);
      const confidencePct = Math.round(match.confidence * 100);
      const isSuccess =
        result.action === "check_in" || result.action === "check_out";

      if (isSuccess) {
        playSuccessChime();
        const timeNow = new Intl.DateTimeFormat("en-IN", {
          timeZone: "Asia/Kolkata",
          hour: "2-digit",
          minute: "2-digit",
          hour12: true,
        }).format(new Date());
        setSuccessTick({
          title: result.action === "check_in" ? t.checkedIn : t.checkedOut,
          subtitle: `${match.employee.full_name} (${match.employee.employee_code}) · ${timeNow}`,
        });
        window.setTimeout(() => setSuccessTick(null), 3000);
      }

      setStatusMsg({
        kind: isSuccess ? "success" : "neutral",
        title: result.message,
        subtitle: `${match.employee.employee_code} · Match ${confidencePct}%${
          location ? ` · ${location.label}` : ""
        }`,
      });
      lastScanRef.current = Date.now() + 3200;
    } catch (err) {
      setStatusMsg({
        kind: "error",
        title: "Scan failed",
        subtitle: err instanceof Error ? err.message : "Unexpected error",
      });
    } finally {
      scanningRef.current = false;
      setScanning(false);
    }
  }, [
    cameraReady,
    employees,
    kioskSession,
    location,
    modelsReady,
    t.ambiguous,
    t.ambiguousSub,
    t.blink,
    t.checkedIn,
    t.checkedOut,
    t.looking,
    t.lookingSub,
    t.notMatched,
    t.notMatchedHint,
    t.notMatchedSub,
  ]);

  useEffect(() => {
    if (!autoScan || !cameraReady || !modelsReady || !isAuthorized) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now < lastScanRef.current) return;
      lastScanRef.current = now + 1800;
      void runScan();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [autoScan, cameraReady, isAuthorized, modelsReady, runScan]);

  if (authLoading || !isAuthorized) {
    return <PageLoader />;
  }

  const faceEnrolledCount = employees.filter(
    (e) => e.face_descriptors && e.face_descriptors.length > 0
  ).length;

  return (
    <div className="animate-vf-in mx-auto max-w-3xl overflow-hidden rounded-[24px] bg-forest-deep p-5 text-cream shadow-xl sm:p-7">
      {/* Terminal Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-gold-light">
            {kioskSession ? kioskSession.hub_name : "Hub Face Kiosk"}
          </p>
          <p className="font-display mt-0.5 text-3xl font-medium tabular-nums text-white">
            {clockText || "--:--:--"}
          </p>
          <p className="text-xs text-cream/70">{t.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLang((prev) => (prev === "en" ? "ta" : "en"))}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/20 bg-white/5 px-3 text-xs font-semibold text-cream hover:bg-white/15"
            aria-label="Toggle English or Tamil"
          >
            <Languages className="h-3.5 w-3.5 text-gold-light" />
            {lang === "en" ? "தமிழ்" : "English"}
          </button>

          <div className="flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/20 bg-white/5 px-3 text-xs text-cream">
            <Video className="h-3.5 w-3.5 text-gold-light" />
            <select
              aria-label="Select preferred camera"
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="max-w-[140px] bg-transparent text-cream focus:outline-none"
            >
              {devices.length === 0 ? (
                <option value="" className="text-ink">
                  Default Camera
                </option>
              ) : (
                devices.map((cam) => (
                  <option
                    key={cam.deviceId}
                    value={cam.deviceId}
                    className="text-ink"
                  >
                    {cam.label}
                  </option>
                ))
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={() => setAutoScan((prev) => !prev)}
            className={`min-h-[38px] rounded-full px-3.5 text-xs font-semibold transition ${
              autoScan
                ? "bg-gold text-forest-deep"
                : "border border-white/20 bg-white/5 text-cream"
            }`}
          >
            {autoScan ? t.autoOn : t.autoOff}
          </button>
        </div>
      </div>

      {/* Offline / Queue / Failed Sync Notices */}
      {(!isOnline || offlineCount > 0 || failedCount > 0) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gold/30 bg-gold/10 px-3.5 py-2 text-xs text-gold-light">
          <span className="inline-flex items-center gap-2">
            <WifiOff className="h-3.5 w-3.5" />
            {!isOnline
              ? `Offline · ${offlineCount} queued (auto-syncs online)`
              : offlineCount > 0
              ? `${offlineCount} queued to sync`
              : `${failedCount} failed sync item${failedCount === 1 ? "" : "s"}`}
          </span>
          <div className="flex items-center gap-3">
            {isOnline && kioskSession && offlineCount > 0 && (
              <button
                type="button"
                onClick={async () => {
                  const res = await syncOfflineKioskQueue(
                    kioskSession.device_token
                  );
                  setOfflineCount(res.remaining);
                  setFailedCount(res.failed);
                }}
                className="font-semibold underline"
              >
                Sync now
              </button>
            )}
            {failedCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearFailedOfflineQueue();
                  setFailedCount(0);
                }}
                className="text-cream/80 underline"
              >
                Clear failed
              </button>
            )}
          </div>
        </div>
      )}

      {lowLight && cameraReady && (
        <div className="mt-3 flex items-center gap-2 rounded-xl border border-gold/30 bg-white/5 px-3.5 py-2 text-xs text-gold-light">
          <SunMedium className="h-4 w-4 shrink-0" />
          <span>{t.lowLight}</span>
        </div>
      )}

      {initError && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/40 bg-danger/15 px-3.5 py-2 text-xs text-red-100"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {initError}
          </span>
          <button
            type="button"
            onClick={() => setInitAttempt((n) => n + 1)}
            className="rounded-full border border-white/25 bg-white/10 px-3 py-1 text-[11px] font-semibold text-white hover:bg-white/20"
          >
            Retry
          </button>
        </div>
      )}

      {cameraError && (
        <div className="mt-3">
          <PermissionHelpCard
            kind="camera"
            reason={cameraError.reason}
            message={cameraError.message}
            dark
            onRetry={() => setCameraRetryTick((n) => n + 1)}
          />
        </div>
      )}

      {/* Camera Viewport */}
      <div className="relative mt-4 aspect-[4/3] overflow-hidden rounded-[20px] border border-white/15 bg-black">
        <video
          ref={videoRef}
          playsInline
          muted
          className="h-full w-full scale-x-[-1] object-cover"
        />

        {/* Organic Sage/Gold Biometric Frame */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div
            className={`h-60 w-48 rounded-[48%] border-2 transition-colors duration-300 sm:h-72 sm:w-56 ${
              scanning
                ? "border-gold-light shadow-[0_0_32px_rgba(232,194,106,0.35)]"
                : "border-sage/80"
            }`}
          />
        </div>

        {successTick && (
          <SuccessTickOverlay
            title={successTick.title}
            subtitle={successTick.subtitle}
          />
        )}

        <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-forest-deep/80 px-3 py-1 text-xs font-medium text-cream backdrop-blur-sm">
          {!modelsReady ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin text-gold-light" />
              <span>Getting scanner ready...</span>
            </>
          ) : !cameraReady ? (
            <span>Starting camera...</span>
          ) : (
            <>
              <span className="h-2 w-2 rounded-full bg-gold-light" />
              <span>Ready · {faceEnrolledCount} profiles</span>
            </>
          )}
        </div>
      </div>

      {/* Footer Controls */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => void refreshLocation()}
          className="inline-flex items-center gap-1.5 text-xs text-cream/80 hover:text-gold-light"
        >
          <MapPin className="h-3.5 w-3.5 text-gold-light" />
          <span>{locationStatus}</span>
          {location && (
            <span className="text-cream/50">(±{location.accuracy}m)</span>
          )}
        </button>

        <button
          type="button"
          disabled={!cameraReady || !modelsReady || scanning}
          onClick={() => void runScan()}
          className="inline-flex min-h-[44px] items-center gap-2 rounded-full bg-gold px-5 py-2 text-sm font-semibold text-forest-deep transition hover:bg-gold-light disabled:opacity-50"
        >
          <ScanFace className="h-4 w-4" />
          {scanning ? t.verifying : t.scanNow}
        </button>
      </div>

      {statusMsg && (
        <div
          className={`mt-4 rounded-xl border px-4 py-3 text-sm ${
            statusMsg.kind === "success"
              ? "border-gold/40 bg-gold/15 text-white"
              : statusMsg.kind === "error"
              ? "border-danger/40 bg-danger/15 text-red-100"
              : "border-white/15 bg-white/5 text-cream"
          }`}
        >
          <p className="font-semibold">{statusMsg.title}</p>
          {statusMsg.subtitle && (
            <p className="mt-0.5 text-xs text-cream/75">{statusMsg.subtitle}</p>
          )}
        </div>
      )}
    </div>
  );
}
