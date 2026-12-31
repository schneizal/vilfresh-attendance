"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CheckCircle2,
  Loader2,
  RotateCcw,
  SwitchCamera,
} from "lucide-react";
import {
  PermissionHelpCard,
  type PermissionProblemReason,
} from "@/components/PermissionHelpCard";
import {
  playChimeTone,
  SuccessTickOverlay,
} from "@/components/SuccessTickOverlay";
import {
  captureFaceAvatarBlob,
  type CapturedAvatar,
} from "@/lib/avatarService";
import {
  detectSingleFaceDescriptor,
  estimateVideoBrightness,
  loadFaceModels,
  type HeadPoseDirection,
} from "@/lib/faceRecognition";

interface EnrollmentStep {
  id: string;
  targetPose: HeadPoseDirection;
  title: string;
  instruction: string;
}

const ENROLLMENT_STEPS: EnrollmentStep[] = [
  {
    id: "front",
    targetPose: "center",
    title: "Straight",
    instruction: "Look straight at the camera",
  },
  {
    id: "left",
    targetPose: "left",
    title: "Left",
    instruction: "Slowly turn your head left",
  },
  {
    id: "right",
    targetPose: "right",
    title: "Right",
    instruction: "Slowly turn your head right",
  },
  {
    id: "up",
    targetPose: "up",
    title: "Chin Up",
    instruction: "Slightly tilt your chin up",
  },
];

export interface GuidedFaceEnrollmentResult {
  descriptors: number[][];
  avatarBlob: Blob;
  avatarPreviewUrl: string;
  avatarMimeType: "image/webp" | "image/jpeg";
  avatarExt: "webp" | "jpg";
}

export function GuidedFaceEnrollment({
  compact = false,
  onComplete,
  onReset,
}: {
  compact?: boolean;
  onComplete: (result: GuidedFaceEnrollmentResult) => void;
  onReset?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stableHitsRef = useRef(0);
  const busyDetectRef = useRef(false);
  const capturedAvatarRef = useRef<CapturedAvatar | null>(null);

  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [cameraActive, setCameraActive] = useState(false);
  const [modelsReady, setModelsReady] = useState(false);
  const [lowLightWarn, setLowLightWarn] = useState(false);
  const [samples, setSamples] = useState<number[][]>([]);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [poseMatched, setPoseMatched] = useState(false);
  const [liveHint, setLiveHint] = useState(
    "Start scan to capture 4 angles & portrait"
  );
  const [camError, setCamError] = useState<{
    reason: PermissionProblemReason;
    message: string;
  } | null>(null);

  const currentStepIndex = samples.length;
  const isComplete = currentStepIndex >= ENROLLMENT_STEPS.length;
  const currentStep = ENROLLMENT_STEPS[currentStepIndex];

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setPoseMatched(false);
    stableHitsRef.current = 0;
  }, []);

  const startCamera = useCallback(
    async (facing?: "user" | "environment") => {
      stopCamera();
      setCamError(null);
      try {
        const chosenFacing = facing ?? facingMode;
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: chosenFacing,
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
          setLiveHint("Center your face in the circle");
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        const isDenied =
          err instanceof DOMException &&
          (err.name === "NotAllowedError" || err.name === "PermissionDeniedError");
        setCamError({
          reason: isDenied ? "denied" : "unavailable",
          message: isDenied
            ? "Camera access is turned off for this site. Follow the steps below to turn it on."
            : "We could not open your camera. Make sure no other app is using it and try again.",
        });
      }
    },
    [facingMode, stopCamera]
  );

  useEffect(() => {
    let mounted = true;
    void loadFaceModels()
      .then(() => {
        if (mounted) setModelsReady(true);
      })
      .catch(() => {
        if (mounted) {
          setCamError({
            reason: "unavailable",
            message: "Could not load the face scanner. Please check your internet connection and tap Try Again.",
          });
        }
      });

    return () => {
      mounted = false;
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (!cameraActive || !modelsReady || isComplete || !currentStep) {
      return;
    }

    const timer = window.setInterval(async () => {
      if (!videoRef.current || busyDetectRef.current) return;
      busyDetectRef.current = true;

      try {
        const luma = estimateVideoBrightness(videoRef.current);
        setLowLightWarn(luma < 52);

        const sample = await detectSingleFaceDescriptor(videoRef.current);
        if (!sample) {
          stableHitsRef.current = 0;
          setPoseMatched(false);
          setLiveHint("Position your face inside the circle");
          return;
        }

        if (sample.faceSizeRatio < 0.2) {
          stableHitsRef.current = 0;
          setPoseMatched(false);
          setLiveHint("Move slightly closer");
          return;
        }

        if (sample.pose !== currentStep.targetPose) {
          stableHitsRef.current = 0;
          setPoseMatched(false);
          setLiveHint(currentStep.instruction);
          return;
        }

        stableHitsRef.current += 1;
        setPoseMatched(true);

        if (stableHitsRef.current === 1) {
          setLiveHint("Hold still...");
          return;
        }

        stableHitsRef.current = 0;
        setPoseMatched(false);

        if (currentStepIndex === 0) {
          try {
            const captured = await captureFaceAvatarBlob(
              videoRef.current,
              sample.box
            );
            if (capturedAvatarRef.current?.previewUrl) {
              URL.revokeObjectURL(capturedAvatarRef.current.previewUrl);
            }
            capturedAvatarRef.current = captured;
            setPreviewUrl(captured.previewUrl);
          } catch {
            // Non-fatal; will retry fallback at completion if needed
          }
        }

        const nextSamples = [...samples, sample.descriptor];
        const nextCount = nextSamples.length;
        playChimeTone(
          nextCount >= ENROLLMENT_STEPS.length ? 880 : 660,
          0.18
        );
        setSamples(nextSamples);

        if (nextCount >= ENROLLMENT_STEPS.length) {
          let avatar = capturedAvatarRef.current;
          if (!avatar && videoRef.current) {
            avatar = await captureFaceAvatarBlob(videoRef.current, sample.box);
            capturedAvatarRef.current = avatar;
            setPreviewUrl(avatar.previewUrl);
          }
          setLiveHint("Face scan & photo ready");
          stopCamera();
          if (avatar) {
            onComplete({
              descriptors: nextSamples,
              avatarBlob: avatar.blob,
              avatarPreviewUrl: avatar.previewUrl,
              avatarMimeType: avatar.mimeType,
              avatarExt: avatar.ext,
            });
          }
        } else {
          setLiveHint(`Captured ${currentStep.title}`);
        }
      } catch {
        // Ignore transient frame errors
      } finally {
        busyDetectRef.current = false;
      }
    }, 280);

    return () => window.clearInterval(timer);
  }, [
    cameraActive,
    currentStep,
    currentStepIndex,
    isComplete,
    modelsReady,
    onComplete,
    samples,
    stopCamera,
  ]);

  const handleReset = () => {
    setSamples([]);
    stableHitsRef.current = 0;
    setPoseMatched(false);
    if (capturedAvatarRef.current?.previewUrl) {
      URL.revokeObjectURL(capturedAvatarRef.current.previewUrl);
    }
    capturedAvatarRef.current = null;
    setPreviewUrl(null);
    setLiveHint(
      cameraActive
        ? ENROLLMENT_STEPS[0].instruction
        : "Start scan to capture 4 angles & portrait"
    );
    onReset?.();
  };

  const progressPct = Math.round(
    (samples.length / ENROLLMENT_STEPS.length) * 100
  );
  const ringCircumference = 2 * Math.PI * 108;
  const ringOffset =
    ringCircumference - (progressPct / 100) * ringCircumference;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="vf-eyebrow">
          Face Scan ({samples.length}/{ENROLLMENT_STEPS.length})
        </span>

        <div className="flex items-center gap-2">
          {samples.length > 0 && (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink"
            >
              <RotateCcw className="h-3 w-3" />
              Retake
            </button>
          )}

          {cameraActive && (
            <button
              type="button"
              onClick={() => {
                const next = facingMode === "user" ? "environment" : "user";
                setFacingMode(next);
                void startCamera(next);
              }}
              className="vf-btn-ghost min-h-[32px] px-2.5 py-1 text-[11px]"
              title="Switch camera"
            >
              <SwitchCamera className="h-3 w-3 text-moss" />
              {facingMode === "user" ? "Front" : "Rear"}
            </button>
          )}

          {!cameraActive && !isComplete ? (
            <button
              type="button"
              onClick={() => void startCamera()}
              className="vf-btn-primary min-h-[34px] px-3.5 py-1 text-xs"
            >
              <Camera className="h-3.5 w-3.5" />
              Start Scan
            </button>
          ) : cameraActive ? (
            <button
              type="button"
              onClick={stopCamera}
              className="vf-btn-ghost min-h-[34px] px-3 py-1 text-xs"
            >
              Stop
            </button>
          ) : null}
        </div>
      </div>

      {camError && (
        <PermissionHelpCard
          kind="camera"
          reason={camError.reason}
          message={camError.message}
          onRetry={() => void startCamera()}
        />
      )}

      {lowLightWarn && cameraActive && (
        <p className="rounded-xl border border-gold/40 bg-gold/10 px-3 py-1.5 text-[11px] font-medium text-[#7c5b14]">
          Low lighting detected — face a brighter light for best accuracy.
        </p>
      )}

      <div className="flex flex-col items-center py-1">
        <div
          className={`relative flex items-center justify-center ${
            compact ? "h-44 w-44" : "h-56 w-56"
          }`}
        >
          <div
            className={`relative overflow-hidden rounded-full bg-cream-d ${
              compact ? "h-36 w-36" : "h-48 w-48"
            }`}
          >
            <video
              ref={videoRef}
              playsInline
              muted
              className="h-full w-full scale-x-[-1] object-cover"
            />
            {isComplete && previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt="Captured verification portrait"
                className="absolute inset-0 h-full w-full object-cover"
              />
            ) : !cameraActive && !isComplete ? (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-ink-muted">
                Camera off
              </div>
            ) : null}
            {isComplete && !previewUrl && (
              <SuccessTickOverlay
                title="Face Scan Complete"
                subtitle="4/4 angles captured"
                compact
              />
            )}
          </div>

          <svg
            className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
            viewBox="0 0 240 240"
          >
            <circle
              cx="120"
              cy="120"
              r="108"
              fill="none"
              stroke="#e4ddc8"
              strokeWidth="6"
            />
            <circle
              cx="120"
              cy="120"
              r="108"
              fill="none"
              stroke={poseMatched ? "#c79a3d" : "#3f5e2d"}
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={ringCircumference}
              strokeDashoffset={ringOffset}
              className="transition-all duration-300"
            />
          </svg>

          {cameraActive && !isComplete && currentStep && (
            <div className="pointer-events-none absolute -bottom-1 flex items-center gap-1 rounded-full bg-forest px-3 py-1 text-xs font-medium text-white">
              {currentStep.targetPose === "left" && (
                <ArrowLeft className="h-3.5 w-3.5" />
              )}
              {currentStep.targetPose === "right" && (
                <ArrowRight className="h-3.5 w-3.5" />
              )}
              {currentStep.targetPose === "up" && (
                <ArrowUp className="h-3.5 w-3.5" />
              )}
              <span>{currentStep.title}</span>
            </div>
          )}

          {isComplete && (
            <div className="pointer-events-none absolute -bottom-1 flex items-center gap-1 rounded-full bg-forest px-3 py-1 text-xs font-medium text-white">
              <CheckCircle2 className="h-3.5 w-3.5 text-gold-light" />
              <span>Ready</span>
            </div>
          )}
        </div>

        <p className="mt-2.5 text-center text-xs text-ink-soft">
          {!modelsReady && cameraActive ? (
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-moss" />
              Getting camera ready...
            </span>
          ) : (
            liveHint
          )}
        </p>

        <div className="mt-2 flex gap-3 text-[11px]">
          {ENROLLMENT_STEPS.map((step, idx) => (
            <span
              key={step.id}
              className={
                idx < samples.length
                  ? "font-semibold text-forest"
                  : idx === samples.length && cameraActive
                  ? "font-semibold text-ink"
                  : "text-ink-muted"
              }
            >
              {idx < samples.length ? "✓ " : ""}
              {step.title}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
