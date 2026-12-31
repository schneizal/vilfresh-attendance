"use client";

import type { Employee, RecognitionResult } from "@/types/attendance";

// Self-hosted in public/models/ so kiosks work 100% offline in rural hubs
const DEFAULT_MODEL_URL = process.env.NEXT_PUBLIC_FACE_MODEL_URL || "/models";

// Lower Euclidean distance = closer match. 0.54 balances accuracy with diverse lighting, glasses, beards, and angles.
export const MATCH_DISTANCE_THRESHOLD = 0.54;
// Require the best match to beat the runner-up employee by at least this margin
export const AMBIGUITY_MARGIN = 0.04;
// Reject tiny distant background faces (ratio of face width to shorter video dimension)
export const MIN_FACE_SIZE_RATIO = 0.12;

type FaceApiModule = typeof import("@vladmandic/face-api");

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoadPromise: Promise<void> | null = null;
let modelsLoaded = false;
let modelsWarmedUp = false;

async function getFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = import("@vladmandic/face-api");
  }
  return faceApiPromise;
}

export async function loadFaceModels(): Promise<void> {
  if (modelsLoaded) return;
  if (modelsLoadPromise) {
    await modelsLoadPromise;
    return;
  }

  modelsLoadPromise = (async () => {
    try {
      const faceapi = await getFaceApi();
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(DEFAULT_MODEL_URL),
        faceapi.nets.faceLandmark68Net.loadFromUri(DEFAULT_MODEL_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(DEFAULT_MODEL_URL),
      ]);
      modelsLoaded = true;
    } catch (err) {
      modelsLoadPromise = null;
      modelsLoaded = false;
      throw err;
    }
  })();

  await modelsLoadPromise;
}

/**
 * Runs a single lightweight dummy detection so TensorFlow.js compiles WebGL
 * shaders at startup instead of stalling on the first employee scan.
 */
export async function warmupFaceModels(): Promise<void> {
  await loadFaceModels();
  if (modelsWarmedUp || typeof document === "undefined") return;
  try {
    const faceapi = await getFaceApi();
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await faceapi.detectSingleFace(
      canvas,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.30 })
    );
    modelsWarmedUp = true;
  } catch {
    // Non-fatal warmup failure
  }
}

export type HeadPoseDirection = "center" | "left" | "right" | "up" | "down";

export interface DetectedFaceSample {
  descriptor: number[];
  box: { x: number; y: number; width: number; height: number };
  yawRatio: number;
  pitchRatio: number;
  faceSizeRatio: number;
  /** Eye Aspect Ratio (drops during a natural blink) */
  eyeAspectRatio: number;
  pose: HeadPoseDirection;
}

function dist2D(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function computeEyeAspectRatio(
  pts: Array<{ x: number; y: number }>,
  startIdx: number
): number {
  const p1 = pts[startIdx];
  const p2 = pts[startIdx + 1];
  const p3 = pts[startIdx + 2];
  const p4 = pts[startIdx + 3];
  const p5 = pts[startIdx + 4];
  const p6 = pts[startIdx + 5];
  const vertical = dist2D(p2, p6) + dist2D(p3, p5);
  const horizontal = Math.max(1, 2 * dist2D(p1, p4));
  return vertical / horizontal;
}

/**
 * Lightweight 32x24 brightness sampler (0-255 luma) for early-morning low-light warnings.
 */
export function estimateVideoBrightness(video: HTMLVideoElement): number {
  if (typeof document === "undefined" || video.readyState < 2) return 128;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 24;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return 128;
    ctx.drawImage(video, 0, 0, 32, 24);
    const { data } = ctx.getImageData(0, 0, 32, 24);
    let sum = 0;
    const pixels = data.length / 4;
    for (let i = 0; i < data.length; i += 4) {
      sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    return Math.round(sum / Math.max(1, pixels));
  } catch {
    return 128;
  }
}

export async function detectSingleFaceDescriptor(
  video: HTMLVideoElement,
  timeoutMs = 4000
): Promise<DetectedFaceSample | null> {
  if (video.readyState < 2 || video.videoWidth === 0) return null;
  await loadFaceModels();
  const faceapi = await getFaceApi();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const runTwoPassDetection = async () => {
    const fast = await faceapi
      .detectSingleFace(
        video,
        new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.30 })
      )
      .withFaceLandmarks()
      .withFaceDescriptor();
    if (fast) return fast;

    // Fallback high-sensitivity pass for smaller faces, backlight, glasses, or darker tones
    return faceapi
      .detectSingleFace(
        video,
        new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.25 })
      )
      .withFaceLandmarks()
      .withFaceDescriptor();
  };

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("FACE_DETECT_TIMEOUT"));
    }, timeoutMs);
  });

  let detection;
  try {
    detection = await Promise.race([runTwoPassDetection(), timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!detection) return null;

  const { x, y, width, height } = detection.detection.box;
  const pts = detection.landmarks.positions;

  const leftJaw = pts[0];
  const rightJaw = pts[16];
  const noseTip = pts[30];
  const chin = pts[8];
  const leftEye = pts[36];
  const rightEye = pts[45];

  const jawWidth = Math.max(1, rightJaw.x - leftJaw.x);
  const yawRatio = (noseTip.x - leftJaw.x) / jawWidth;

  const eyeMidY = (leftEye.y + rightEye.y) / 2;
  const faceHeight = Math.max(1, chin.y - eyeMidY);
  const pitchRatio = (noseTip.y - eyeMidY) / faceHeight;

  const faceSizeRatio =
    width / Math.max(1, Math.min(video.videoWidth, video.videoHeight));

  const leftEar = computeEyeAspectRatio(pts, 36);
  const rightEar = computeEyeAspectRatio(pts, 42);
  const eyeAspectRatio = (leftEar + rightEar) / 2;

  let pose: HeadPoseDirection = "center";
  if (yawRatio > 0.55) {
    pose = "left";
  } else if (yawRatio < 0.45) {
    pose = "right";
  } else if (pitchRatio < 0.38) {
    pose = "up";
  } else if (pitchRatio > 0.55) {
    pose = "down";
  }

  return {
    descriptor: Array.from(detection.descriptor),
    box: { x, y, width, height },
    yawRatio,
    pitchRatio,
    faceSizeRatio,
    eyeAspectRatio,
    pose,
  };
}

/**
 * Hardened 2-frame liveness check (~420ms apart):
 * Requires a natural eye blink OR genuine 3D yaw/pitch head movement.
 * Removes the trivially spoofable 2D box-translation tremor shortcut.
 */
export function checkBasicLiveness(
  frame1: DetectedFaceSample,
  frame2: DetectedFaceSample
): { live: boolean; reason?: string } {
  const earDelta = Math.abs(frame1.eyeAspectRatio - frame2.eyeAspectRatio);
  const yawDelta = Math.abs(frame1.yawRatio - frame2.yawRatio);
  const pitchDelta = Math.abs(frame1.pitchRatio - frame2.pitchRatio);

  const selfDistance = euclideanDistance(frame1.descriptor, frame2.descriptor);
  if (selfDistance > 0.48) {
    return {
      live: false,
      reason: "Face changed during verification. Hold steady and retry.",
    };
  }

  const blinked =
    earDelta > 0.018 ||
    frame1.eyeAspectRatio < 0.22 ||
    frame2.eyeAspectRatio < 0.22;
  const headTurned = yawDelta > 0.014 || pitchDelta > 0.014;

  if (blinked || headTurned) {
    return { live: true };
  }

  return {
    live: false,
    reason:
      "Liveness check: please blink or slightly turn your head (static photos are blocked).",
  };
}

/**
 * Multi-frame liveness check across 2–4 rapid frames:
 * Requires a natural eye blink OR genuine 3D yaw/pitch head movement.
 * No 2D box-translation shortcut is allowed so sliding static photos stay blocked.
 */
export function checkLivenessSequence(frames: DetectedFaceSample[]): {
  live: boolean;
  bestSample?: DetectedFaceSample;
  reason?: string;
} {
  if (frames.length < 2) {
    return {
      live: false,
      reason: "Keep your face visible inside the frame.",
    };
  }

  const anchor = frames[0];
  let minEar = Infinity;
  let maxEar = -Infinity;
  let minYaw = Infinity;
  let maxYaw = -Infinity;
  let minPitch = Infinity;
  let maxPitch = -Infinity;

  for (const frame of frames) {
    if (euclideanDistance(anchor.descriptor, frame.descriptor) > 0.48) {
      return {
        live: false,
        reason: "Face changed during verification. Hold steady and retry.",
      };
    }
    if (frame.eyeAspectRatio < minEar) minEar = frame.eyeAspectRatio;
    if (frame.eyeAspectRatio > maxEar) maxEar = frame.eyeAspectRatio;
    if (frame.yawRatio < minYaw) minYaw = frame.yawRatio;
    if (frame.yawRatio > maxYaw) maxYaw = frame.yawRatio;
    if (frame.pitchRatio < minPitch) minPitch = frame.pitchRatio;
    if (frame.pitchRatio > maxPitch) maxPitch = frame.pitchRatio;
  }

  const blinked = maxEar - minEar > 0.018 || minEar < 0.22;
  const headTurned = maxYaw - minYaw > 0.013 || maxPitch - minPitch > 0.013;

  if (blinked || headTurned) {
    let bestSample = frames[0];
    let bestScore = Infinity;
    for (const f of frames) {
      const score =
        Math.abs(f.yawRatio - 0.5) +
        Math.abs(f.pitchRatio - 0.45) +
        (f.eyeAspectRatio < 0.22 ? 0.15 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestSample = f;
      }
    }
    return { live: true, bestSample };
  }

  return {
    live: false,
    reason:
      "Liveness check: please blink or slightly turn your head (static photos are blocked).",
  };
}

export type FaceBurstResult =
  | { status: "no_face" }
  | { status: "lost_face" }
  | { status: "timeout" }
  | { status: "liveness_failed"; reason: string }
  | { status: "verified"; sample: DetectedFaceSample };

/**
 * Captures up to `maxFrames` spaced by `intervalMs`, exiting early as soon as
 * natural liveness (blink or 3D head movement) is verified.
 */
export async function captureVerifiedFaceBurst(
  video: HTMLVideoElement,
  options?: {
    maxFrames?: number;
    intervalMs?: number;
    timeoutMs?: number;
    minFaceSizeRatio?: number;
  }
): Promise<FaceBurstResult> {
  const maxFrames = options?.maxFrames ?? 6;
  const intervalMs = options?.intervalMs ?? 220;
  const timeoutMs = options?.timeoutMs ?? 4000;
  const minFaceSizeRatio = options?.minFaceSizeRatio ?? MIN_FACE_SIZE_RATIO;

  let frame1: DetectedFaceSample | null;
  try {
    frame1 = await detectSingleFaceDescriptor(video, timeoutMs);
  } catch (err) {
    if (err instanceof Error && err.message === "FACE_DETECT_TIMEOUT") {
      return { status: "timeout" };
    }
    throw err;
  }

  if (!frame1 || frame1.faceSizeRatio < minFaceSizeRatio) {
    return { status: "no_face" };
  }

  const frames: DetectedFaceSample[] = [frame1];
  let consecutiveMisses = 0;

  for (let i = 1; i < maxFrames; i++) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (video.readyState < 2 || video.videoWidth === 0) {
      return { status: "lost_face" };
    }

    let next: DetectedFaceSample | null;
    try {
      next = await detectSingleFaceDescriptor(video, timeoutMs);
    } catch (err) {
      if (err instanceof Error && err.message === "FACE_DETECT_TIMEOUT") {
        return { status: "timeout" };
      }
      throw err;
    }

    if (!next || next.faceSizeRatio < minFaceSizeRatio) {
      consecutiveMisses += 1;
      if (consecutiveMisses < 2) continue;
      if (frames.length >= 2) break;
      return { status: "lost_face" };
    }
    consecutiveMisses = 0;

    frames.push(next);
    const liveness = checkLivenessSequence(frames);
    if (liveness.live && liveness.bestSample) {
      return { status: "verified", sample: liveness.bestSample };
    }
    if (liveness.reason?.includes("Face changed")) {
      return { status: "liveness_failed", reason: liveness.reason };
    }
  }

  const finalCheck = checkLivenessSequence(frames);
  return {
    status: "liveness_failed",
    reason:
      finalCheck.reason || "Please blink or slightly turn your head.",
  };
}

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function matchEmployeeFace(
  liveDescriptor: number[],
  employees: Employee[],
  threshold = MATCH_DISTANCE_THRESHOLD,
  ambiguityMargin = AMBIGUITY_MARGIN
): RecognitionResult {
  let bestEmployee: Employee | undefined;
  let bestDistance = Infinity;
  let secondBestDistance = Infinity;

  for (const emp of employees) {
    if (!emp.face_descriptors || emp.face_descriptors.length === 0) continue;
    let empBest = Infinity;
    for (const stored of emp.face_descriptors) {
      const dist = euclideanDistance(liveDescriptor, stored);
      if (dist < empBest) empBest = dist;
    }
    if (empBest < bestDistance) {
      secondBestDistance = bestDistance;
      bestDistance = empBest;
      bestEmployee = emp;
    } else if (empBest < secondBestDistance) {
      secondBestDistance = empBest;
    }
  }

  const withinThreshold = Boolean(bestEmployee && bestDistance <= threshold);
  const ambiguous =
    withinThreshold &&
    Number.isFinite(secondBestDistance) &&
    secondBestDistance - bestDistance < ambiguityMargin;
  const matched = withinThreshold && !ambiguous;

  const confidence = Number.isFinite(bestDistance)
    ? Math.max(0, Math.min(1, 1 - bestDistance))
    : 0;

  return {
    matched,
    ambiguous,
    employee: matched ? bestEmployee : undefined,
    distance: bestDistance,
    confidence,
  };
}

/**
 * Checks if newly enrolled descriptors match an already-registered employee.
 */
export function findDuplicateEnrolledEmployee(
  descriptors: number[][],
  employees: Employee[],
  excludeEmployeeId?: string,
  threshold = 0.44
): Employee | null {
  for (const sample of descriptors) {
    for (const emp of employees) {
      if (excludeEmployeeId && emp.id === excludeEmployeeId) continue;
      if (!emp.face_descriptors || emp.face_descriptors.length === 0) continue;
      for (const stored of emp.face_descriptors) {
        if (euclideanDistance(sample, stored) <= threshold) {
          return emp;
        }
      }
    }
  }
  return null;
}
