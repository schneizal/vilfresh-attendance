"use client";

import type { Employee, RecognitionResult } from "@/types/attendance";

const DEFAULT_MODEL_URL =
  process.env.NEXT_PUBLIC_FACE_MODEL_URL ||
  "https://cdn.jsdelivr.net/npm/@vladmandic/face-api/model";

// Lower Euclidean distance = closer match. 0.48 is a reliable production balance.
export const MATCH_DISTANCE_THRESHOLD = 0.48;

type FaceApiModule = typeof import("@vladmandic/face-api");

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoaded = false;

async function getFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = import("@vladmandic/face-api");
  }
  return faceApiPromise;
}

export async function loadFaceModels(): Promise<void> {
  if (modelsLoaded) return;
  const faceapi = await getFaceApi();
  await Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(DEFAULT_MODEL_URL),
    faceapi.nets.faceLandmark68Net.loadFromUri(DEFAULT_MODEL_URL),
    faceapi.nets.faceRecognitionNet.loadFromUri(DEFAULT_MODEL_URL),
  ]);
  modelsLoaded = true;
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

export async function detectSingleFaceDescriptor(
  video: HTMLVideoElement
): Promise<DetectedFaceSample | null> {
  if (video.readyState < 2 || video.videoWidth === 0) return null;
  await loadFaceModels();
  const faceapi = await getFaceApi();

  const detection = await faceapi
    .detectSingleFace(
      video,
      new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 })
    )
    .withFaceLandmarks()
    .withFaceDescriptor();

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

  const faceSizeRatio = width / Math.max(1, video.videoWidth);

  // Average Eye Aspect Ratio across left (36..41) and right (42..47) eyes
  const leftEar = computeEyeAspectRatio(pts, 36);
  const rightEar = computeEyeAspectRatio(pts, 42);
  const eyeAspectRatio = (leftEar + rightEar) / 2;

  let pose: HeadPoseDirection = "center";
  if (yawRatio > 0.59) {
    pose = "left";
  } else if (yawRatio < 0.41) {
    pose = "right";
  } else if (pitchRatio < 0.36) {
    pose = "up";
  } else if (pitchRatio > 0.54) {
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
 * Basic anti-spoofing liveness check across 2 frames (~450ms apart):
 * Detects natural eye blink OR subtle 3D head/face motion that static photos lack.
 */
export function checkBasicLiveness(
  frame1: DetectedFaceSample,
  frame2: DetectedFaceSample
): { live: boolean; reason?: string } {
  const earDelta = Math.abs(frame1.eyeAspectRatio - frame2.eyeAspectRatio);
  const yawDelta = Math.abs(frame1.yawRatio - frame2.yawRatio);
  const pitchDelta = Math.abs(frame1.pitchRatio - frame2.pitchRatio);
  const boxMove =
    Math.hypot(frame1.box.x - frame2.box.x, frame1.box.y - frame2.box.y) /
    Math.max(1, frame1.box.width);

  // Ensure it's the same person in both frames (prevents swapping faces mid-check)
  const selfDistance = euclideanDistance(frame1.descriptor, frame2.descriptor);
  if (selfDistance > 0.42) {
    return { live: false, reason: "Face changed during verification. Hold steady and retry." };
  }

  // Pass if natural blink, slight head turn/nod, or natural micro-movement detected
  const blinked = earDelta > 0.025 || frame1.eyeAspectRatio < 0.22 || frame2.eyeAspectRatio < 0.22;
  const microMoved = yawDelta > 0.012 || pitchDelta > 0.012 || boxMove > 0.015;

  if (blinked || microMoved) {
    return { live: true };
  }

  return {
    live: false,
    reason: "Liveness check: please blink or slightly move your head (static photos are blocked).",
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
  threshold = MATCH_DISTANCE_THRESHOLD
): RecognitionResult {
  let bestEmployee: Employee | undefined;
  let bestDistance = Infinity;

  for (const emp of employees) {
    if (!emp.face_descriptors || emp.face_descriptors.length === 0) continue;
    for (const stored of emp.face_descriptors) {
      const dist = euclideanDistance(liveDescriptor, stored);
      if (dist < bestDistance) {
        bestDistance = dist;
        bestEmployee = emp;
      }
    }
  }

  const matched = Boolean(bestEmployee && bestDistance <= threshold);
  const confidence = Number.isFinite(bestDistance)
    ? Math.max(0, Math.min(1, 1 - bestDistance))
    : 0;

  return {
    matched,
    employee: matched ? bestEmployee : undefined,
    distance: bestDistance,
    confidence,
  };
}
