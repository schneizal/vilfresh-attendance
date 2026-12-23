"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MapPin, ScanFace, Video, WifiOff } from "lucide-react";
import {
  playSuccessChime,
  SuccessTickOverlay,
} from "@/components/SuccessTickOverlay";
import { useAuth } from "@/context/AuthContext";
import { useCameraDevices } from "@/hooks/useCameraDevices";
import {
  getOfflineQueue,
  listEmployees,
  listKioskEmployees,
  recordFaceAttendance,
  recordKioskAttendanceViaRpc,
  syncOfflineKioskQueue,
} from "@/lib/attendanceService";
import { sendKioskHeartbeat } from "@/lib/authService";
import {
  checkBasicLiveness,
  detectSingleFaceDescriptor,
  loadFaceModels,
  matchEmployeeFace,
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

export default function KioskPage() {
  const router = useRouter();
  const { loading: authLoading, profile, kioskSession, setKioskSession } =
    useAuth();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastScanRef = useRef<number>(0);

  const { devices, selectedDeviceId, setSelectedDeviceId, refreshDevices } =
    useCameraDevices();

  const [employees, setEmployees] = useState<Employee[]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [autoScan, setAutoScan] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [offlineCount, setOfflineCount] = useState(0);
  const [statusMsg, setStatusMsg] = useState<StatusMessage | null>(null);
  const [successTick, setSuccessTick] = useState<{
    title: string;
    subtitle: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState<GeoLocationData | null>(null);
  const [locationStatus, setLocationStatus] = useState<string>("Locating...");

  const refreshLocation = useCallback(async () => {
    setLocationStatus("Detecting GPS...");
    try {
      const loc = await captureCurrentLocation();
      setLocation(loc);
      setLocationStatus(loc.label);
    } catch {
      setLocation(null);
      setLocationStatus("Location unavailable");
    }
  }, []);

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
      setError(null);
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
        setError(
          err instanceof Error
            ? err.message
            : "Unable to access camera. Check browser permissions."
        );
      }
    },
    [refreshDevices, stopCamera]
  );

  // Track online/offline state & auto-sync queued check-ins when reconnected
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOnline(navigator.onLine);
    setOfflineCount(getOfflineQueue().length);

    const handleOnline = async () => {
      setIsOnline(true);
      try {
        const refreshed = kioskSession
          ? await listKioskEmployees(kioskSession.device_token)
          : await listEmployees();
        setEmployees(refreshed);
      } catch {
        // Non-fatal on reconnect
      }
      if (kioskSession) {
        const res = await syncOfflineKioskQueue(kioskSession.device_token);
        setOfflineCount(res.remaining);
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
    const allowed =
      Boolean(kioskSession) ||
      profile?.role === "owner" ||
      profile?.role === "admin";
    if (!allowed) {
      router.replace("/login");
    }
  }, [authLoading, kioskSession, profile, router]);

  useEffect(() => {
    void refreshLocation();
  }, [refreshLocation]);

  useEffect(() => {
    if (authLoading) return;
    let active = true;
    (async () => {
      try {
        const loadEmps = kioskSession
          ? listKioskEmployees(kioskSession.device_token)
          : listEmployees();
        const [loadedEmployees] = await Promise.all([
          loadEmps,
          loadFaceModels(),
        ]);
        if (!active) return;
        setEmployees(loadedEmployees);
        setModelsReady(true);

        // Attempt to sync any previously queued offline check-ins on startup
        if (kioskSession && navigator.onLine && getOfflineQueue().length > 0) {
          const syncRes = await syncOfflineKioskQueue(kioskSession.device_token);
          if (active) setOfflineCount(syncRes.remaining);
        }
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : "Failed to initialize kiosk."
        );
      }
    })();

    return () => {
      active = false;
    };
  }, [authLoading, kioskSession]);

  // Keep kiosk screen awake while running (Screen Wake Lock API)
  useEffect(() => {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    let wakeLock: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = async () => {
      try {
        if (document.visibilityState !== "visible" || disposed) return;
        wakeLock = await navigator.wakeLock.request("screen");
      } catch {
        // Ignore browser restrictions (battery saver / unsupported)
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

  // Auto-sync employee profiles every 5 minutes so newly enrolled staff appear without reloading
  useEffect(() => {
    if (authLoading) return;
    const interval = window.setInterval(async () => {
      if (!navigator.onLine) return;
      try {
        const refreshed = kioskSession
          ? await listKioskEmployees(kioskSession.device_token)
          : await listEmployees();
        setEmployees(refreshed);
      } catch {
        // Silent background refresh
      }
    }, 5 * 60 * 1000);

    return () => window.clearInterval(interval);
  }, [authLoading, kioskSession]);

  // 2-minute Kiosk heartbeat for Online/Offline monitoring & instant remote revocation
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
    let cancelled = false;
    void startCamera(selectedDeviceId, () => cancelled);
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [selectedDeviceId, startCamera, stopCamera]);

  const runScan = useCallback(async () => {
    if (!videoRef.current || !cameraReady || !modelsReady || scanning) return;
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

    setScanning(true);
    try {
      const frame1 = await detectSingleFaceDescriptor(videoRef.current);
      if (!frame1) {
        setStatusMsg({
          kind: "neutral",
          title: "Looking for a face...",
          subtitle: "Face the camera clearly.",
        });
        return;
      }

      // Brief 420ms second frame for basic anti-spoofing liveness check
      await new Promise((r) => window.setTimeout(r, 420));
      if (!videoRef.current) return;
      const frame2 = await detectSingleFaceDescriptor(videoRef.current);
      if (!frame2) return;

      const liveness = checkBasicLiveness(frame1, frame2);
      if (!liveness.live) {
        setStatusMsg({
          kind: "neutral",
          title: "Blink or move slightly",
          subtitle: liveness.reason,
        });
        return;
      }

      const match = matchEmployeeFace(frame2.descriptor, enrolledWithFace);
      if (!match.matched || !match.employee) {
        setStatusMsg({
          kind: "neutral",
          title: "Face not recognized",
          subtitle: "Adjust lighting or ask an Admin to re-register your face.",
        });
        return;
      }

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
        const timeNow = new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        setSuccessTick({
          title: result.action === "check_in" ? "Checked In" : "Checked Out",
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
      setScanning(false);
    }
  }, [cameraReady, employees, kioskSession, location, modelsReady, scanning]);

  useEffect(() => {
    if (!autoScan || !cameraReady || !modelsReady) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (now < lastScanRef.current) return;
      lastScanRef.current = now + 1800;
      void runScan();
    }, 1800);
    return () => window.clearInterval(timer);
  }, [autoScan, cameraReady, modelsReady, runScan]);

  const faceEnrolledCount = employees.filter(
    (e) => e.face_descriptors && e.face_descriptors.length > 0
  ).length;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">
            {kioskSession ? kioskSession.hub_name : "Face Attendance Kiosk"}
          </h1>
          <p className="text-sm text-gray-500">
            Look at the camera and blink naturally to check in or check out.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs text-gray-700">
            <Video className="h-3.5 w-3.5 text-green-600" />
            <select
              aria-label="Select preferred camera"
              value={selectedDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="max-w-[170px] bg-transparent focus:outline-none"
            >
              {devices.length === 0 ? (
                <option value="">Default Camera</option>
              ) : (
                devices.map((cam) => (
                  <option key={cam.deviceId} value={cam.deviceId}>
                    {cam.label}
                  </option>
                ))
              )}
            </select>
          </div>

          <button
            type="button"
            onClick={() => setAutoScan((prev) => !prev)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
              autoScan
                ? "bg-green-600 text-white"
                : "border border-gray-200 text-gray-700"
            }`}
          >
            {autoScan ? "Auto-Scan On" : "Auto-Scan Off"}
          </button>
        </div>
      </div>

      {(!isOnline || offlineCount > 0) && (
        <div className="flex items-center justify-between gap-2 border-l-2 border-green-600 pl-3 text-xs text-gray-700">
          <span className="inline-flex items-center gap-1.5">
            <WifiOff className="h-3.5 w-3.5 text-green-700" />
            {!isOnline
              ? `Offline Mode · ${offlineCount} queued check-in${
                  offlineCount === 1 ? "" : "s"
                } (will auto-sync when internet returns)`
              : `${offlineCount} offline check-in${
                  offlineCount === 1 ? "" : "s"
                } waiting to sync`}
          </span>
          {isOnline && kioskSession && offlineCount > 0 && (
            <button
              type="button"
              onClick={async () => {
                const res = await syncOfflineKioskQueue(
                  kioskSession.device_token
                );
                setOfflineCount(res.remaining);
              }}
              className="font-medium text-green-700 hover:underline"
            >
              Sync now
            </button>
          )}
        </div>
      )}

      {error && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {error}
        </p>
      )}

      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-gray-950">
        <video
          ref={videoRef}
          playsInline
          muted
          className="h-full w-full scale-x-[-1] object-cover"
        />

        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-56 w-44 rounded-3xl border-2 border-green-500/70 sm:h-64 sm:w-52" />
        </div>

        {successTick && (
          <SuccessTickOverlay
            title={successTick.title}
            subtitle={successTick.subtitle}
          />
        )}

        <div className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-xs text-white">
          {!modelsReady ? (
            <>
              <Loader2 className="h-3 w-3 animate-spin text-green-400" />
              <span>Loading models...</span>
            </>
          ) : !cameraReady ? (
            <span>Starting camera...</span>
          ) : (
            <>
              <span className="h-2 w-2 rounded-full bg-green-400" />
              <span>Ready · {faceEnrolledCount} profiles</span>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-4">
        <button
          type="button"
          onClick={() => void refreshLocation()}
          className="inline-flex items-center gap-1.5 text-xs text-gray-600 hover:text-green-700"
        >
          <MapPin className="h-3.5 w-3.5 text-green-600" />
          <span>{locationStatus}</span>
          {location && (
            <span className="text-gray-400">(±{location.accuracy}m)</span>
          )}
        </button>

        <button
          type="button"
          disabled={!cameraReady || !modelsReady || scanning}
          onClick={() => void runScan()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
        >
          <ScanFace className="h-4 w-4" />
          {scanning ? "Verifying..." : "Scan Now"}
        </button>
      </div>

      {statusMsg && (
        <div
          className={`border-l-2 pl-3 text-sm ${
            statusMsg.kind === "success"
              ? "border-green-600 text-gray-900"
              : statusMsg.kind === "error"
              ? "border-red-600 text-red-700"
              : "border-gray-300 text-gray-700"
          }`}
        >
          <p className="font-semibold">{statusMsg.title}</p>
          {statusMsg.subtitle && (
            <p className="text-xs text-gray-500">{statusMsg.subtitle}</p>
          )}
        </div>
      )}
    </div>
  );
}
