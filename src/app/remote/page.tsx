"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, CheckCircle2, ExternalLink, MapPin, RefreshCw, ScanFace, SunMedium, Video } from "lucide-react";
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
import { recordRemoteExceptionAttendance } from "@/lib/attendanceService";
import {
  captureVerifiedFaceBurst,
  estimateVideoBrightness,
  loadFaceModels,
  matchEmployeeFace,
  warmupFaceModels,
} from "@/lib/faceRecognition";
import {
  buildGoogleMapsUrl,
  captureCurrentLocation,
  LocationCaptureError,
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
  const [locationProblem, setLocationProblem] =
    useState<PermissionProblemReason | null>(null);
  const [cameraProblem, setCameraProblem] = useState<{
    reason: PermissionProblemReason;
    message: string;
  } | null>(null);
  const [reason, setReason] = useState("");

  const [modelsReady, setModelsReady] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);
  const [lowLight, setLowLight] = useState(false);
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
      setCameraProblem(null);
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
        const videoTrack = stream.getVideoTracks()[0];
        if (videoTrack) {
          videoTrack.onended = () => {
            setCameraActive(false);
          };
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
          void refreshDevices();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        const isDenied =
          err instanceof DOMException &&
          (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
        setCameraProblem({
          reason: isDenied ? "denied" : "unavailable",
          message: isDenied
            ? "Camera access is turned off for this site. Follow the steps below to turn it on."
            : "We could not open your camera. Make sure no other app is using it and try again.",
        });
      }
    },
    [refreshDevices, selectedDeviceId, stopCamera]
  );

  const fetchLocation = useCallback(async () => {
    setLocating(true);
    setLocationError(null);
    setLocationProblem(null);
    try {
      const loc = await captureCurrentLocation({
        freshOnly: true,
        maxAccuracyMeters: 500,
      });
      setLocation(loc);
    } catch (err) {
      stopCamera();
      setLocation(null);
      if (err instanceof LocationCaptureError) {
        setLocationError(err.message);
        setLocationProblem(
          err.code === "PERMISSION_DENIED"
            ? "denied"
            : err.code === "WEAK_SIGNAL"
            ? "weak"
            : err.code === "TIMEOUT"
            ? "timeout"
            : "unavailable"
        );
      } else {
        setLocationError("Could not find your location right now.");
        setLocationProblem("unavailable");
      }
    } finally {
      setLocating(false);
    }
  }, []);

  useEffect(() => {
    if (!profile) return;
    void fetchLocation();
    void loadFaceModels()
      .then(() => {
        setModelsReady(true);
        void warmupFaceModels();
      })
      .catch((err) => {
        setResultMsg({
          kind: "err",
          title: "Face model failed to load",
          subtitle:
            err instanceof Error
              ? err.message
              : "Check your connection and refresh the page.",
        });
      });
    return () => stopCamera();
  }, [fetchLocation, profile, stopCamera]);

  const handleVerifyAndCheckIn = async () => {
    if (!linkedEmployee) {
      setResultMsg({
        kind: "err",
        title: "Your face is not set up yet",
        subtitle: `Please ask your supervisor or hub admin to add your face scan for ${profile?.email}.`,
      });
      return;
    }
    if (!videoRef.current || !cameraActive || !modelsReady) {
      setResultMsg({
        kind: "err",
        title: "Please tap 'Start Camera' first",
      });
      return;
    }

    setVerifying(true);
    setResultMsg(null);
    try {
      // Always capture a brand-new live GPS reading right at the moment of check-in (no cached/manual location)
      let liveLocation: GeoLocationData;
      try {
        liveLocation = await captureCurrentLocation({
          freshOnly: true,
          maxAccuracyMeters: 500,
        });
        setLocation(liveLocation);
        setLocationError(null);
        setLocationProblem(null);
      } catch (locErr) {
        stopCamera();
        setLocation(null);
        const msg =
          locErr instanceof Error
            ? locErr.message
            : "We need your current location to finish checking in.";
        setLocationError(msg);
        if (locErr instanceof LocationCaptureError) {
          setLocationProblem(
            locErr.code === "PERMISSION_DENIED"
              ? "denied"
              : locErr.code === "WEAK_SIGNAL"
              ? "weak"
              : locErr.code === "TIMEOUT"
              ? "timeout"
              : "unavailable"
          );
        }
        setResultMsg({
          kind: "err",
          title: "Location Needed",
          subtitle: msg,
        });
        return;
      }

      const luma = estimateVideoBrightness(videoRef.current);
      setLowLight(luma < 52);

      const burst = await captureVerifiedFaceBurst(videoRef.current);

      if (burst.status === "timeout") {
        setResultMsg({
          kind: "err",
          title: "Taking a bit long — let's try again",
          subtitle: "Hold your phone steady in good light and tap the button again.",
        });
        return;
      }

      if (burst.status === "no_face") {
        setResultMsg({
          kind: "err",
          title: "We couldn't see your face",
          subtitle: "Look straight into the camera in good light and try again.",
        });
        return;
      }

      if (burst.status === "lost_face") {
        setResultMsg({
          kind: "err",
          title: "Face moved out of view",
          subtitle: "Keep your face inside the camera box and try again.",
        });
        return;
      }

      if (burst.status === "liveness_failed") {
        setResultMsg({
          kind: "err",
          title: "Blink or move slightly",
          subtitle: "Please blink once or slightly turn your head while scanning.",
        });
        return;
      }

      const match = matchEmployeeFace(burst.sample.descriptor, [linkedEmployee]);
      if (match.ambiguous || !match.matched) {
        setResultMsg({
          kind: "err",
          title: "Face didn't match your account",
          subtitle: `Make sure you are in good lighting (expected ${linkedEmployee.full_name}).`,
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
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in mx-auto max-w-xl space-y-6">
      <div>
        <p className="vf-eyebrow">Field &amp; Off-Site Check-In</p>
        <h1 className="font-display mt-1 text-3xl font-medium tracking-tight text-ink">
          Remote Check-In
        </h1>
        <p className="mt-0.5 text-sm text-ink-muted">
          {profile.full_name} · Two quick steps: share your location, then take
          a quick selfie.
        </p>
      </div>

      {/* Simple 2-Step Visual Guide */}
      <div className="grid grid-cols-2 gap-2.5 text-xs">
        <div
          className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 font-medium ${
            location
              ? "border-forest/30 bg-forest/10 text-forest"
              : "border-gold/40 bg-gold/10 text-[#7c5b14]"
          }`}
        >
          {location ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-forest" />
          ) : (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-gold text-[11px] font-bold text-forest-deep">
              1
            </span>
          )}
          <span>{location ? "Location Ready" : "Step 1: Turn on Location"}</span>
        </div>

        <div
          className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 font-medium ${
            !location
              ? "border-line bg-cream-d/50 text-ink-muted"
              : cameraActive
              ? "border-forest/30 bg-forest/10 text-forest"
              : "border-moss/30 bg-white text-ink"
          }`}
        >
          {cameraActive ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-forest" />
          ) : (
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-cream-d text-[11px] font-bold text-ink">
              2
            </span>
          )}
          <span>Step 2: Take Selfie</span>
        </div>
      </div>

      {!loadingEmployee && !linkedEmployee && (
        <p
          role="alert"
          className="rounded-xl border border-danger/25 bg-red-50/70 px-4 py-2.5 text-xs font-medium text-danger"
        >
          {profile.role === "owner" || profile.role === "admin" ? (
            <>
              Your account (<strong>{profile.email}</strong>) is not linked to
              an employee profile yet. Register yourself under{" "}
              <strong>Registration</strong> to use Remote Check-In.
            </>
          ) : (
            <>
              Your face is not set up for <strong>{profile.email}</strong> yet.
              Please ask your supervisor or hub admin to add your face scan
              first.
            </>
          )}
        </p>
      )}

      {/* Location Accuracy Meter & Reason */}
      <div className="vf-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium text-ink">
            <MapPin className="h-4 w-4 shrink-0 text-moss" />
            {location ? (
              <div className="flex flex-wrap items-center gap-2">
                <span>{location.label}</span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    location.accuracy <= 50
                      ? "bg-forest/10 text-forest"
                      : location.accuracy <= 250
                      ? "bg-gold/15 text-[#8a6518]"
                      : "bg-red-50 text-danger"
                  }`}
                >
                  {location.accuracy <= 50
                    ? `Accurate (±${location.accuracy}m)`
                    : location.accuracy <= 250
                    ? `Ready (±${location.accuracy}m)`
                    : `Weak Signal (±${location.accuracy}m) — step outside`}
                </span>
                <span className="text-[10px] text-ink-muted">
                  Live GPS re-checked on submit
                </span>
              </div>
            ) : locationError ? (
              <span className="text-danger">{locationError}</span>
            ) : (
              <span className="text-ink-muted">Finding your location...</span>
            )}
          </div>

          <div className="flex items-center gap-3 text-xs">
            {location && (
              <a
                href={buildGoogleMapsUrl(location.latitude, location.longitude)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-moss hover:underline"
              >
                Map <ExternalLink className="h-3 w-3" />
              </a>
            )}
            <button
              type="button"
              disabled={locating}
              onClick={() => void fetchLocation()}
              className="inline-flex items-center gap-1 font-medium text-ink-soft hover:text-ink"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${locating ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="remote-reason" className="sr-only">
            Reason for remote check-in
          </label>
          <input
            id="remote-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Where are you working today? (optional, e.g. Milk route)"
            className="vf-input"
          />
        </div>
      </div>

      {/* Camera Verification — Locked until Location is Active */}
      {!location ? (
        locationProblem ? (
          <PermissionHelpCard
            kind="location"
            reason={locationProblem}
            message={locationError}
            busy={locating}
            onRetry={() => void fetchLocation()}
          />
        ) : (
          <div className="vf-card space-y-3 p-6 text-center">
            <p className="text-sm font-semibold text-ink">
              Finding Your Location...
            </p>
            <p className="text-xs text-ink-muted">
              If your phone asks to allow Location, please tap{" "}
              <strong>Allow</strong>.
            </p>
            <button
              type="button"
              disabled={locating}
              onClick={() => void fetchLocation()}
              className="vf-btn-primary"
            >
              <MapPin className="h-3.5 w-3.5" />
              {locating ? "Finding Location..." : "Allow & Find Location"}
            </button>
          </div>
        )
      ) : (
        <div className="vf-card space-y-3 p-5">
          {cameraProblem && (
            <PermissionHelpCard
              kind="camera"
              reason={cameraProblem.reason}
              message={cameraProblem.message}
              onRetry={() => void startCamera()}
            />
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs text-ink">
              <Video className="h-4 w-4 text-moss" />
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
                className="vf-btn-ghost"
              >
                <Camera className="h-3.5 w-3.5" />
                Start Camera
              </button>
            ) : (
              <button
                type="button"
                onClick={stopCamera}
                className="text-xs font-medium text-ink-muted hover:text-ink"
              >
                Stop Camera
              </button>
            )}
          </div>

          {lowLight && cameraActive && (
            <div className="flex items-center gap-2 rounded-xl border border-gold/40 bg-gold/10 px-3.5 py-2 text-xs font-medium text-[#7c5b14]">
              <SunMedium className="h-4 w-4 shrink-0" />
              <span>Low light detected — face a brighter light for faster verification.</span>
            </div>
          )}

          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-line bg-forest-deep">
            <video
              ref={videoRef}
              playsInline
              muted
              className="h-full w-full scale-x-[-1] object-cover"
            />
            {!cameraActive && (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-cream/70">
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
            className="vf-btn-primary w-full"
          >
            <ScanFace className="h-4 w-4" />
            {verifying ? "Verifying..." : "Verify & Check In"}
          </button>
        </div>
      )}

      {resultMsg && (
        <div
          role={resultMsg.kind === "err" ? "alert" : "status"}
          className={`rounded-xl border px-4 py-3 text-sm ${
            resultMsg.kind === "ok"
              ? "border-moss/25 bg-white text-ink shadow-sm"
              : "border-danger/25 bg-red-50/80 text-danger"
          }`}
        >
          <p className="font-semibold">{resultMsg.title}</p>
          {resultMsg.subtitle && (
            <p className="text-xs text-ink-muted">{resultMsg.subtitle}</p>
          )}
        </div>
      )}
    </div>
  );
}
