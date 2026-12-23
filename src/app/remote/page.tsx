"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, ExternalLink, Loader2, MapPin, RefreshCw, ScanFace, Video } from "lucide-react";
import {
  playSuccessChime,
  SuccessTickOverlay,
} from "@/components/SuccessTickOverlay";
import { useAuth } from "@/context/AuthContext";
import { useCameraDevices } from "@/hooks/useCameraDevices";
import { recordRemoteExceptionAttendance } from "@/lib/attendanceService";
import {
  checkBasicLiveness,
  detectSingleFaceDescriptor,
  loadFaceModels,
  matchEmployeeFace,
} from "@/lib/faceRecognition";
import {
  buildGoogleMapsUrl,
  captureCurrentLocation,
  type GeoLocationData,
} from "@/lib/locationService";
import { getSupabaseClient } from "@/lib/supabase";
import type { Employee } from "@/types/attendance";

export default function RemoteCheckInPage() {
  const router = useRouter();
  const { loading: authLoading, profile, kioskSession } = useAuth();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const { devices, selectedDeviceId, setSelectedDeviceId, refreshDevices } =
    useCameraDevices();

  const [linkedEmployee, setLinkedEmployee] = useState<Employee | null>(null);
  const [loadingEmployee, setLoadingEmployee] = useState(true);

  const [location, setLocation] = useState<GeoLocationData | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const [modelsReady, setModelsReady] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [resultMsg, setResultMsg] = useState<{
    kind: "ok" | "err";
    title: string;
    subtitle?: string;
  } | null>(null);
  const [successTick, setSuccessTick] = useState<{
    title: string;
    subtitle: string;
  } | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (kioskSession) {
      router.replace("/kiosk");
      return;
    }
    if (!profile) {
      router.replace("/login");
    }
  }, [authLoading, kioskSession, profile, router]);

  useEffect(() => {
    if (!profile) return;
    (async () => {
      setLoadingEmployee(true);
      try {
        const supabase = getSupabaseClient();
        if (!supabase) return;
        let emp: Employee | null = null;

        if (profile.employee_id) {
          const { data } = await supabase
            .from("employees")
            .select("*")
            .eq("id", profile.employee_id)
            .eq("is_active", true)
            .maybeSingle();
          emp = (data as Employee | null) ?? null;
        }

        if (!emp) {
          const { data } = await supabase
            .from("employees")
            .select("*")
            .ilike("email", profile.email)
            .eq("is_active", true)
            .maybeSingle();
          emp = (data as Employee | null) ?? null;
        }

        setLinkedEmployee(emp);
      } finally {
        setLoadingEmployee(false);
      }
    })();
  }, [profile]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string) => {
      stopCamera();
      try {
        const chosenId = deviceId ?? selectedDeviceId;
        const constraints: MediaTrackConstraints = chosenId
          ? {
              deviceId: { exact: chosenId },
              width: { ideal: 640 },
              height: { ideal: 480 },
            }
          : {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 480 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: constraints,
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
          void refreshDevices();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setResultMsg({
          kind: "err",
          title: "Camera unavailable",
          subtitle:
            err instanceof Error ? err.message : "Allow camera permission.",
        });
      }
    },
    [refreshDevices, selectedDeviceId, stopCamera]
  );

  const fetchLocation = useCallback(async () => {
    setLocating(true);
    setLocationError(null);
    try {
      const loc = await captureCurrentLocation({ freshOnly: true });
      setLocation(loc);
    } catch (err) {
      setLocation(null);
      setLocationError(
        err instanceof Error ? err.message : "Could not detect GPS location."
      );
    } finally {
      setLocating(false);
    }
  }, []);

  useEffect(() => {
    if (!profile) return;
    void fetchLocation();
    void loadFaceModels().then(() => setModelsReady(true));
    return () => stopCamera();
  }, [fetchLocation, profile, stopCamera]);

  const handleVerifyAndCheckIn = async () => {
    if (!linkedEmployee) {
      setResultMsg({
        kind: "err",
        title: "No face profile linked to your account",
        subtitle: `Ask an Admin to register your face under ${profile?.email}.`,
      });
      return;
    }
    if (!videoRef.current || !cameraActive || !modelsReady) {
      setResultMsg({
        kind: "err",
        title: "Start camera first",
      });
      return;
    }

    setVerifying(true);
    setResultMsg(null);
    try {
      // Always capture a brand-new live GPS reading right at the moment of check-in (no cached/manual location)
      let liveLocation: GeoLocationData;
      try {
        liveLocation = await captureCurrentLocation({ freshOnly: true });
        setLocation(liveLocation);
        setLocationError(null);
      } catch (locErr) {
        setLocation(null);
        const msg =
          locErr instanceof Error
            ? locErr.message
            : "Live GPS location is required to complete Remote Check-In.";
        setLocationError(msg);
        setResultMsg({
          kind: "err",
          title: "Live GPS Required",
          subtitle: msg,
        });
        return;
      }

      const frame1 = await detectSingleFaceDescriptor(videoRef.current);
      if (!frame1) {
        setResultMsg({
          kind: "err",
          title: "No face detected",
          subtitle: "Face the camera in good lighting.",
        });
        return;
      }

      // Brief 420ms second frame for basic anti-spoofing liveness check
      await new Promise((r) => window.setTimeout(r, 420));
      if (!videoRef.current) return;
      const frame2 = await detectSingleFaceDescriptor(videoRef.current);
      if (!frame2) {
        setResultMsg({
          kind: "err",
          title: "Face lost during verification",
          subtitle: "Stay in front of the camera and retry.",
        });
        return;
      }

      const liveness = checkBasicLiveness(frame1, frame2);
      if (!liveness.live) {
        setResultMsg({
          kind: "err",
          title: "Liveness check failed",
          subtitle: liveness.reason,
        });
        return;
      }

      const match = matchEmployeeFace(frame2.descriptor, [linkedEmployee]);
      if (!match.matched) {
        setResultMsg({
          kind: "err",
          title: "Face does not match your account",
          subtitle: `Expected ${linkedEmployee.full_name} (${linkedEmployee.employee_code}).`,
        });
        return;
      }

      const res = await recordRemoteExceptionAttendance(
        linkedEmployee,
        match.confidence,
        liveLocation,
        reason
      );

      if (res.action === "check_in" || res.action === "check_out") {
        playSuccessChime();
        const timeNow = new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        });
        setSuccessTick({
          title:
            res.action === "check_in"
              ? "Remote Check-In Recorded"
              : "Remote Check-Out Recorded",
          subtitle: `${linkedEmployee.full_name} · ${timeNow} · ${liveLocation.label}`,
        });
        window.setTimeout(() => setSuccessTick(null), 3500);
      }

      setResultMsg({
        kind: "ok",
        title: res.message,
        subtitle: `Verified Live GPS: ${liveLocation.label} (±${liveLocation.accuracy}m) · Match ${Math.round(
          match.confidence * 100
        )}%`,
      });
    } catch (err) {
      setResultMsg({
        kind: "err",
        title: "Check-in failed",
        subtitle: err instanceof Error ? err.message : "Unexpected error",
      });
    } finally {
      setVerifying(false);
    }
  };

  if (authLoading || !profile) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-green-600" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Remote Check-In</h1>
        <p className="text-sm text-gray-500">
          Signed in as {profile.full_name}. Recorded separately under Remote
          Exceptions with your GPS location.
        </p>
      </div>

      {!loadingEmployee && !linkedEmployee && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          No face profile linked to <strong>{profile.email}</strong> yet. Ask an
          Admin to register your face first.
        </p>
      )}

      {/* Location & Reason */}
      <div className="space-y-3 border-y border-gray-200 py-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-gray-800">
            <MapPin className="h-4 w-4 text-green-600" />
            {location ? (
              <span>
                {location.label}{" "}
                <span className="text-gray-400">(±{location.accuracy}m)</span>
              </span>
            ) : locationError ? (
              <span className="text-red-600">{locationError}</span>
            ) : (
              <span className="text-gray-500">Detecting GPS location...</span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs">
            {location && (
              <a
                href={buildGoogleMapsUrl(location.latitude, location.longitude)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-green-700 hover:underline"
              >
                Map <ExternalLink className="h-3 w-3" />
              </a>
            )}
            <button
              type="button"
              disabled={locating}
              onClick={() => void fetchLocation()}
              className="inline-flex items-center gap-1 text-gray-600 hover:text-gray-900"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${locating ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Reason (e.g., Field milk collection, off-site visit)"
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
        />
      </div>

      {/* Camera Verification — Locked until Live GPS is Active */}
      {!location ? (
        <div className="space-y-3 border-b border-gray-200 pb-6 text-center">
          <p className="text-sm font-medium text-gray-900">
            GPS Location Required
          </p>
          <p className="text-xs text-gray-500">
            Remote check-in only works using your device&apos;s live GPS. Manual
            location selection is disabled.
          </p>
          <button
            type="button"
            disabled={locating}
            onClick={() => void fetchLocation()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-4 py-2 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            <MapPin className="h-3.5 w-3.5" />
            {locating ? "Detecting Live GPS..." : "Allow & Detect Live GPS"}
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs text-gray-700">
              <Video className="h-4 w-4 text-green-600" />
              <select
                aria-label="Select preferred camera"
                value={selectedDeviceId}
                onChange={(e) => {
                  setSelectedDeviceId(e.target.value);
                  if (cameraActive) void startCamera(e.target.value);
                }}
                className="max-w-[190px] bg-transparent focus:outline-none"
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

            {!cameraActive ? (
              <button
                type="button"
                onClick={() => void startCamera()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
              >
                <Camera className="h-3.5 w-3.5" />
                Start Camera
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="text-xs text-gray-500 hover:text-gray-900"
              >
                Stop Camera
              </button>
            )}
          </div>

          <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-gray-950">
            <video
              ref={videoRef}
              playsInline
              muted
              className="h-full w-full scale-x-[-1] object-cover"
            />
            {!cameraActive && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400">
                Start camera to verify your face
              </div>
            )}
            {successTick && (
              <SuccessTickOverlay
                title={successTick.title}
                subtitle={successTick.subtitle}
              />
            )}
          </div>

          <button
            type="button"
            disabled={
              !cameraActive ||
              !modelsReady ||
              !location ||
              !linkedEmployee ||
              verifying
            }
            onClick={() => void handleVerifyAndCheckIn()}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            <ScanFace className="h-4 w-4" />
            {verifying
              ? "Verifying Live GPS & Face..."
              : "Verify Live GPS & Face to Check In"}
          </button>
        </div>
      )}

      {resultMsg && (
        <div
          className={`border-l-2 pl-3 text-sm ${
            resultMsg.kind === "ok"
              ? "border-green-600 text-gray-900"
              : "border-red-600 text-red-700"
          }`}
        >
          <p className="font-semibold">{resultMsg.title}</p>
          {resultMsg.subtitle && (
            <p className="text-xs text-gray-500">{resultMsg.subtitle}</p>
          )}
        </div>
      )}
    </div>
  );
}
