"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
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
  mode: "center" | "any_side" | "other_side";
  title: string;
  instruction: string;
}

const ENROLLMENT_STEPS: EnrollmentStep[] = [
  {
    id: "front",
    mode: "center",
    title: "Straight",
    instruction: "Look straight at the camera",
  },
  {
    id: "side1",
    mode: "any_side",
    title: "Turn Slightly",
    instruction: "Turn your head slightly to one side",
  },
  {
    id: "side2",
    mode: "other_side",
    title: "Other Side",
    instruction: "Now turn slightly to the other side",
  },
  {
    id: "front2",
    mode: "center",
    title: "Straight Again",
    instruction: "Look straight with a natural expression",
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
  const busyDetectRef = useRef(false);
  const capturedAvatarRef = useRef<CapturedAvatar | null>(null);
  const firstSideRef = useRef<"left" | "right" | null>(null);
  const cooldownUntilRef = useRef<number>(0);

  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [cameraActive, setCameraActive] = useState(false);
  const [modelsReady, setModelsReady] = useState(false);
  const [lowLightWarn, setLowLightWarn] = useState(false);
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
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
    setShowManualFallback(false);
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

  const commitSample = useCallback(
    async (
      descriptor: number[],
      box: { x: number; y: number; width: number; height: number },
      pose: HeadPoseDirection
    ) => {
      if (!currentStep) return;

      if (currentStep.mode === "any_side" && (pose === "left" || pose === "right")) {
        firstSideRef.current = pose;
      }

      if (currentStepIndex === 0 && videoRef.current) {
        try {
          const captured = await captureFaceAvatarBlob(videoRef.current, box);
          if (capturedAvatarRef.current?.previewUrl) {
            URL.revokeObjectURL(capturedAvatarRef.current.previewUrl);
          }
          capturedAvatarRef.current = captured;
          setPreviewUrl(captured.previewUrl);
        } catch {
          // Non-fatal; will retry fallback at completion if needed
        }
      }

      const nextSamples = [...samples, descriptor];
      const nextCount = nextSamples.length;
      cooldownUntilRef.current = Date.now() + 650;
      playChimeTone(nextCount >= ENROLLMENT_STEPS.length ? 880 : 660, 0.18);
      setSamples(nextSamples);
      setShowManualFallback(false);

      if (nextCount >= ENROLLMENT_STEPS.length) {
        let avatar = capturedAvatarRef.current;
        if (!avatar && videoRef.current) {
          try {
            avatar = await captureFaceAvatarBlob(videoRef.current, box);
            capturedAvatarRef.current = avatar;
            setPreviewUrl(avatar.previewUrl);
          } catch {
            // Fall through to fallback portrait so user is never stranded at 4/4
          }
        }
        if (!avatar) {
          const fallbackCanvas = document.createElement("canvas");
          fallbackCanvas.width = 64;
          fallbackCanvas.height = 64;
          const fallbackBlob = await new Promise<Blob>((resolve) => {
            fallbackCanvas.toBlob(
              (b) =>
                resolve(
                  b ?? new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: "image/jpeg" })
                ),
              "image/jpeg",
              0.8
            );
          });
          const fallbackUrl = URL.createObjectURL(fallbackBlob);
          avatar = {
            blob: fallbackBlob,
            previewUrl: fallbackUrl,
            mimeType: "image/jpeg",
            ext: "jpg",
          };
          capturedAvatarRef.current = avatar;
          setPreviewUrl(fallbackUrl);
        }
        setLiveHint("Face scan & photo ready");
        stopCamera();
        onComplete({
          descriptors: nextSamples,
          avatarBlob: avatar.blob,
          avatarPreviewUrl: avatar.previewUrl,
          avatarMimeType: avatar.mimeType,
          avatarExt: avatar.ext,
        });
      } else {
        setLiveHint(`Captured ${currentStep.title}`);
      }
    },
    [currentStep, currentStepIndex, onComplete, samples, stopCamera]
  );

  useEffect(() => {
    if (!cameraActive || !modelsReady || isComplete) {
      setShowManualFallback(false);
      return;
    }
    setShowManualFallback(false);
    const fallbackTimer = window.setTimeout(() => {
      setShowManualFallback(true);
    }, 4000);
    return () => window.clearTimeout(fallbackTimer);
  }, [cameraActive, currentStepIndex, isComplete, modelsReady]);

  const handleManualCapture = useCallback(async () => {
    if (!videoRef.current || !modelsReady || isComplete || manualBusy) return;
    setManualBusy(true);
    try {
      const sample = await detectSingleFaceDescriptor(videoRef.current);
      if (!sample) {
        setLiveHint("No face detected — face the light and try again");
        return;
      }
      await commitSample(sample.descriptor, sample.box, sample.pose);
    } catch {
      setLiveHint("Could not capture frame — hold steady and try again");
    } finally {
      setManualBusy(false);
    }
  }, [commitSample, isComplete, manualBusy, modelsReady]);

  useEffect(() => {
    if (!cameraActive || !modelsReady || isComplete || !currentStep) {
      return;
    }

    const timer = window.setInterval(async () => {
      if (!videoRef.current || busyDetectRef.current) return;
      if (Date.now() < cooldownUntilRef.current) return;
      busyDetectRef.current = true;

      try {
        const luma = estimateVideoBrightness(videoRef.current);
        setLowLightWarn(luma < 52);

        const sample = await detectSingleFaceDescriptor(videoRef.current);
        if (!sample) {
          setPoseMatched(false);
          setLiveHint("Position your face inside the circle");
          return;
        }

        if (sample.faceSizeRatio < 0.13) {
          setPoseMatched(false);
          setLiveHint("Move slightly closer");
          return;
        }

        const expectedOtherSide: "left" | "right" =
          firstSideRef.current === "left" ? "right" : "left";
        const matchesStep =
          currentStep.mode === "center"
            ? sample.pose === "center"
            : currentStep.mode === "any_side"
            ? sample.pose === "left" || sample.pose === "right"
            : sample.pose === expectedOtherSide;

        if (!matchesStep) {
          setPoseMatched(false);
          setLiveHint(currentStep.instruction);
          return;
        }

        setPoseMatched(true);
        await commitSample(sample.descriptor, sample.box, sample.pose);
        setPoseMatched(false);
      } catch {
        // Ignore transient frame errors
      } finally {
        busyDetectRef.current = false;
      }
    }, 280);

    return () => window.clearInterval(timer);
  }, [cameraActive, commitSample, currentStep, isComplete, modelsReady]);

  const handleReset = () => {
    setSamples([]);
    firstSideRef.current = null;
    cooldownUntilRef.current = 0;
    setPoseMatched(false);
    setShowManualFallback(false);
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
              className={`h-full w-full object-cover ${
                facingMode === "user" ? "scale-x-[-1]" : ""
              }`}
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
              {currentStep.mode === "any_side" && (
                <ArrowLeft className="h-3.5 w-3.5" />
              )}
              {currentStep.mode === "other_side" && (
                <ArrowRight className="h-3.5 w-3.5" />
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

        {showManualFallback && cameraActive && modelsReady && !isComplete && (
          <button
            type="button"
            disabled={manualBusy}
            onClick={() => void handleManualCapture()}
            className="vf-btn-ghost mt-2 min-h-[34px] border-moss/30 px-3.5 py-1 text-xs font-semibold text-forest disabled:opacity-60"
          >
            {manualBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Camera className="h-3.5 w-3.5" />
            )}
            Capture Manually
          </button>
        )}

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
