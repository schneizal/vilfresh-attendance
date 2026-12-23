"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CheckCircle2,
  Loader2,
  Pencil,
  RotateCcw,
  ScanFace,
  Trash2,
  Video,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ListSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import { SuccessTickOverlay } from "@/components/SuccessTickOverlay";
import { useCameraDevices } from "@/hooks/useCameraDevices";
import {
  createEmployee,
  deactivateEmployee,
  listEmployeeLateRecords,
  updateEmployeeProfile,
} from "@/lib/attendanceService";
import { createAccountInvite } from "@/lib/authService";
import {
  detectSingleFaceDescriptor,
  loadFaceModels,
  type HeadPoseDirection,
} from "@/lib/faceRecognition";
import {
  ALL_WEEKDAYS,
  DEFAULT_WORKING_DAYS,
  type Employee,
  type EmployeeLateRecord,
  type Weekday,
} from "@/types/attendance";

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

const DEPARTMENTS = [
  "Delivery / VillagePreneur",
  "Collection Hub",
  "Dairy Processing & Packing",
  "Quality & Cold Chain",
  "Office & Admin",
];

function playCaptureChime(finalStep = false) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(finalStep ? 880 : 660, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.18);
  } catch {
    // Ignore audio restrictions
  }
}

function toggleWeekday(list: Weekday[], day: Weekday): Weekday[] {
  if (list.includes(day)) {
    return list.length > 1 ? list.filter((d) => d !== day) : list;
  }
  return ALL_WEEKDAYS.filter((d) => list.includes(d) || d === day);
}

export default function EmployeesPage() {
  const router = useRouter();
  const { loading: authLoading, profile, kioskSession } = useAuth();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stableHitsRef = useRef<number>(0);
  const busyDetectRef = useRef<boolean>(false);

  const { devices, selectedDeviceId, setSelectedDeviceId, refreshDevices } =
    useCameraDevices();

  const [records, setRecords] = useState<EmployeeLateRecord[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);

  // Registration form
  const [employeeCode, setEmployeeCode] = useState("");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [department, setDepartment] = useState(DEPARTMENTS[0]);
  const [hubLocation, setHubLocation] = useState("Coimbatore Central");
  const [shiftStart, setShiftStart] = useState("06:00");
  const [shiftEnd, setShiftEnd] = useState("14:00");
  const [workingDays, setWorkingDays] = useState<Weekday[]>([
    ...DEFAULT_WORKING_DAYS,
  ]);
  const [lateAlertExempt, setLateAlertExempt] = useState(false);

  // Inline full editor for existing employees (Admin / Owner)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editDept, setEditDept] = useState(DEPARTMENTS[0]);
  const [editHub, setEditHub] = useState("");
  const [editStart, setEditStart] = useState("06:00");
  const [editEnd, setEditEnd] = useState("14:00");
  const [editDays, setEditDays] = useState<Weekday[]>([...DEFAULT_WORKING_DAYS]);
  const [editLateExempt, setEditLateExempt] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Face Re-Scan mode for an existing employee
  const [rescanEmployee, setRescanEmployee] = useState<Employee | null>(null);

  // Confirm deactivation dialog
  const [deactivateTarget, setDeactivateTarget] = useState<Employee | null>(
    null
  );
  const [deactivating, setDeactivating] = useState(false);

  // Guided face scan state
  const [samples, setSamples] = useState<number[][]>([]);
  const [liveHint, setLiveHint] = useState<string>(
    "Start scan to auto-capture 4 face angles"
  );
  const [poseMatched, setPoseMatched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const currentStepIndex = samples.length;
  const isEnrollmentComplete = currentStepIndex >= ENROLLMENT_STEPS.length;
  const currentStep = ENROLLMENT_STEPS[currentStepIndex];

  const refreshEmployees = useCallback(async () => {
    setLoadingList(true);
    try {
      const data = await listEmployeeLateRecords();
      setRecords(data);
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to load employees.",
      });
    } finally {
      setLoadingList(false);
    }
  }, []);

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
    async (deviceId?: string) => {
      stopCamera();
      setFeedback(null);
      try {
        const chosenId = deviceId ?? selectedDeviceId;
        const videoConstraints: MediaTrackConstraints = chosenId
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
          video: videoConstraints,
          audio: false,
        });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraActive(true);
          setLiveHint("Center your face in the circle");
          void refreshDevices();
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setFeedback({
          type: "err",
          text:
            err instanceof Error
              ? err.message
              : "Camera access denied. Allow webcam permissions.",
        });
      }
    },
    [refreshDevices, selectedDeviceId, stopCamera]
  );

  useEffect(() => {
    if (authLoading) return;
    if (kioskSession) {
      router.replace("/kiosk");
      return;
    }
    if (!profile) {
      router.replace("/login");
      return;
    }
    if (profile.role !== "owner" && profile.role !== "admin") {
      router.replace("/remote");
      return;
    }
    void refreshEmployees();
    void loadFaceModels()
      .then(() => setModelsReady(true))
      .catch((err) =>
        setFeedback({
          type: "err",
          text:
            err instanceof Error ? err.message : "Could not load face models.",
        })
      );
    return () => stopCamera();
  }, [authLoading, kioskSession, profile, refreshEmployees, router, stopCamera]);

  useEffect(() => {
    if (!cameraActive || !modelsReady || isEnrollmentComplete || !currentStep) {
      return;
    }

    const timer = window.setInterval(async () => {
      if (!videoRef.current || busyDetectRef.current) return;
      busyDetectRef.current = true;

      try {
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
        const nextCount = currentStepIndex + 1;
        playCaptureChime(nextCount >= ENROLLMENT_STEPS.length);
        setSamples((prev) => [...prev, sample.descriptor]);
        setLiveHint(
          nextCount >= ENROLLMENT_STEPS.length
            ? "Face scan complete"
            : `Captured ${currentStep.title}`
        );
      } catch {
        // Ignore transient frame errors
      } finally {
        busyDetectRef.current = false;
      }
    }, 280);

    return () => window.clearInterval(timer);
  }, [cameraActive, currentStep, currentStepIndex, isEnrollmentComplete, modelsReady]);

  const handleResetScan = () => {
    setSamples([]);
    stableHitsRef.current = 0;
    setPoseMatched(false);
    setLiveHint(
      cameraActive
        ? ENROLLMENT_STEPS[0].instruction
        : "Start scan to auto-capture 4 face angles"
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isEnrollmentComplete) {
      setFeedback({
        type: "err",
        text: "Complete all 4 guided face angles before saving.",
      });
      return;
    }

    setSaving(true);
    setFeedback(null);
    try {
      const created = await createEmployee({
        employee_code: employeeCode,
        full_name: fullName,
        phone,
        email,
        department,
        hub_location: hubLocation,
        shift_start: `${shiftStart}:00`,
        shift_end: `${shiftEnd}:00`,
        working_days: workingDays,
        late_alert_exempt: lateAlertExempt,
        face_descriptors: samples,
      });

      if (email.trim()) {
        try {
          await createAccountInvite({
            email: email.trim(),
            full_name: fullName.trim(),
            role: "employee",
            employee_id: created.id,
          });
        } catch {
          // Non-fatal
        }
      }

      setEmployeeCode("");
      setFullName("");
      setPhone("");
      setEmail("");
      setLateAlertExempt(false);
      setSamples([]);
      stopCamera();
      setFeedback({
        type: "ok",
        text: email.trim()
          ? "Employee registered with schedule and mobile account authorized."
          : "Employee registered with schedule.",
      });
      await refreshEmployees();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to save employee.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveRescanFace = async () => {
    if (!rescanEmployee || !isEnrollmentComplete) return;
    setSaving(true);
    setFeedback(null);
    try {
      await updateEmployeeProfile(rescanEmployee.id, {
        face_descriptors: samples,
      });
      const targetName = rescanEmployee.full_name;
      setRescanEmployee(null);
      setSamples([]);
      stopCamera();
      setFeedback({
        type: "ok",
        text: `Updated 4-angle face profile for ${targetName}. Past attendance logs are untouched.`,
      });
      await refreshEmployees();
    } catch (err) {
      setFeedback({
        type: "err",
        text:
          err instanceof Error
            ? err.message
            : "Failed to save updated face scan.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleStartRescan = (emp: Employee) => {
    setRescanEmployee(emp);
    setEditingId(null);
    setSamples([]);
    stableHitsRef.current = 0;
    setPoseMatched(false);
    setFeedback(null);
    void startCamera();
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleStartEditEmployee = (rec: EmployeeLateRecord) => {
    setEditingId(rec.employee.id);
    setEditName(rec.employee.full_name);
    setEditPhone(rec.employee.phone || "");
    setEditEmail(rec.employee.email || "");
    setEditDept(rec.employee.department);
    setEditHub(rec.employee.hub_location);
    setEditStart(rec.employee.shift_start.slice(0, 5));
    setEditEnd(rec.employee.shift_end.slice(0, 5));
    setEditDays([...rec.employee.working_days]);
    setEditLateExempt(Boolean(rec.employee.late_alert_exempt));
    setFeedback(null);
  };

  const handleSaveEditEmployee = async (employeeId: string) => {
    if (!editName.trim() || !editHub.trim()) {
      setFeedback({
        type: "err",
        text: "Full Name and Hub Location are required.",
      });
      return;
    }
    setSavingEdit(true);
    setFeedback(null);
    try {
      await updateEmployeeProfile(employeeId, {
        full_name: editName,
        phone: editPhone || null,
        email: editEmail || null,
        department: editDept,
        hub_location: editHub,
        shift_start: `${editStart}:00`,
        shift_end: `${editEnd}:00`,
        working_days: editDays,
        late_alert_exempt: editLateExempt,
      });
      setEditingId(null);
      setFeedback({ type: "ok", text: "Employee profile & schedule updated." });
      await refreshEmployees();
    } catch (err) {
      setFeedback({
        type: "err",
        text:
          err instanceof Error ? err.message : "Failed to update employee.",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDeactivate = async () => {
    if (!deactivateTarget) return;
    setDeactivating(true);
    try {
      await deactivateEmployee(deactivateTarget.id);
      setDeactivateTarget(null);
      setFeedback({
        type: "ok",
        text: `Removed ${deactivateTarget.full_name} from active employees.`,
      });
      await refreshEmployees();
    } catch (err) {
      setFeedback({
        type: "err",
        text: err instanceof Error ? err.message : "Failed to remove employee.",
      });
    } finally {
      setDeactivating(false);
    }
  };

  const progressPct = Math.round(
    (samples.length / ENROLLMENT_STEPS.length) * 100
  );
  const ringCircumference = 2 * Math.PI * 108;
  const ringOffset =
    ringCircumference - (progressPct / 100) * ringCircumference;

  return (
    <div className="animate-vf-in space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-gray-900">
            Registration
          </h1>
          <p className="text-sm text-gray-500">
            Enroll staff, shifts, and face profiles.
          </p>
        </div>

        <div className="flex items-center gap-1.5 rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs text-gray-700">
          <Video className="h-3.5 w-3.5 text-green-600" />
          <select
            aria-label="Select preferred camera"
            value={selectedDeviceId}
            onChange={(e) => {
              const nextId = e.target.value;
              setSelectedDeviceId(nextId);
              if (cameraActive) void startCamera(nextId);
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
      </div>

      {feedback && (
        <p
          className={`border-l-2 pl-3 text-xs font-medium ${
            feedback.type === "ok"
              ? "border-green-600 text-green-800"
              : "border-red-600 text-red-700"
          }`}
        >
          {feedback.text}
        </p>
      )}

      <div className="grid gap-10 lg:grid-cols-2">
        {/* Left: Registration Form OR Re-Scan Face Mode */}
        <form onSubmit={handleSubmit} className="space-y-5">
          {rescanEmployee ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-green-600 pl-3 py-1">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-green-700">
                  Re-Scanning Face
                </p>
                <p className="text-sm font-medium text-gray-900">
                  {rescanEmployee.full_name} ({rescanEmployee.employee_code})
                </p>
                <p className="text-xs text-gray-500">
                  Capture 4 angles to update face profile.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRescanEmployee(null);
                  setSamples([]);
                  stopCamera();
                }}
                className="text-xs font-medium text-gray-600 hover:text-gray-900"
              >
                Cancel
              </button>
            </div>
          ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Employee Code
              </label>
              <input
                required
                value={employeeCode}
                onChange={(e) => setEmployeeCode(e.target.value)}
                placeholder="VF-102"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Full Name
              </label>
              <input
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ramesh Kumar"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Phone
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ramesh@gmail.com"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Department
              </label>
              <select
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              >
                {DEPARTMENTS.map((dept) => (
                  <option key={dept} value={dept}>
                    {dept}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Hub Location
              </label>
              <input
                required
                value={hubLocation}
                onChange={(e) => setHubLocation(e.target.value)}
                placeholder="Coimbatore Central"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Check-In
              </label>
              <input
                type="time"
                required
                value={shiftStart}
                onChange={(e) => setShiftStart(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-gray-700">
                Check-Out
              </label>
              <input
                type="time"
                required
                value={shiftEnd}
                onChange={(e) => setShiftEnd(e.target.value)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
              />
            </div>

            <div className="sm:col-span-2">
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-medium text-gray-700">
                  Working Days
                </label>
                <span className="text-xs text-green-700">
                  {workingDays.length} days / week
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_WEEKDAYS.map((day) => {
                  const selected = workingDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() =>
                        setWorkingDays((prev) => toggleWeekday(prev, day))
                      }
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                        selected
                          ? "bg-green-600 text-white"
                          : "border border-gray-200 text-gray-600 hover:bg-gray-50"
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
              <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-gray-700">
                <input
                  type="checkbox"
                  checked={lateAlertExempt}
                  onChange={(e) => setLateAlertExempt(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-gray-300 text-green-600 accent-green-600"
                />
                <span>Flexible timing (exempt from late alerts)</span>
              </label>
            </div>
          </div>
          )}

          {/* Guided Face Scan Area */}
          <div className="space-y-4 border-t border-gray-200 pt-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-gray-700">
                Face Scan ({samples.length}/{ENROLLMENT_STEPS.length})
              </span>

              <div className="flex items-center gap-2">
                {samples.length > 0 && (
                  <button
                    type="button"
                    onClick={handleResetScan}
                    className="inline-flex items-center gap-1 text-xs text-gray-500 hover:text-gray-900"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                )}

                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={() => void startCamera()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Start Scan
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="rounded-lg border border-gray-200 px-2.5 py-1 text-xs text-gray-600 hover:bg-gray-50"
                  >
                    Stop
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col items-center py-2">
              <div className="relative flex h-56 w-56 items-center justify-center">
                <div className="relative h-48 w-48 overflow-hidden rounded-full bg-gray-100">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="h-full w-full scale-x-[-1] object-cover"
                  />
                  {!cameraActive && !isEnrollmentComplete && (
                    <div className="absolute inset-0 flex items-center justify-center text-xs text-gray-400">
                      Camera off
                    </div>
                  )}
                  {isEnrollmentComplete && (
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
                    stroke="#e5e7eb"
                    strokeWidth="6"
                  />
                  <circle
                    cx="120"
                    cy="120"
                    r="108"
                    fill="none"
                    stroke={poseMatched ? "#22c55e" : "#16a34a"}
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={ringCircumference}
                    strokeDashoffset={ringOffset}
                    className="transition-all duration-300"
                  />
                </svg>

                {cameraActive && !isEnrollmentComplete && currentStep && (
                  <div className="pointer-events-none absolute -bottom-1 flex items-center gap-1 rounded-full bg-green-600 px-3 py-1 text-xs font-medium text-white">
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

                {isEnrollmentComplete && (
                  <div className="pointer-events-none absolute -bottom-1 flex items-center gap-1 rounded-full bg-green-600 px-3 py-1 text-xs font-medium text-white">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Complete</span>
                  </div>
                )}
              </div>

              <p className="mt-3 text-center text-xs text-gray-600">
                {!modelsReady && cameraActive ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-green-600" />
                    Loading face models...
                  </span>
                ) : (
                  liveHint
                )}
              </p>

              <div className="mt-3 flex gap-4 text-xs">
                {ENROLLMENT_STEPS.map((step, idx) => (
                  <span
                    key={step.id}
                    className={
                      idx < samples.length
                        ? "font-semibold text-green-700"
                        : idx === samples.length && cameraActive
                        ? "font-medium text-gray-900"
                        : "text-gray-400"
                    }
                  >
                    {idx < samples.length ? "✓ " : ""}
                    {step.title}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {rescanEmployee ? (
            <button
              type="button"
              disabled={saving || !isEnrollmentComplete}
              onClick={() => void handleSaveRescanFace()}
              className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save New Face Scan"}
            </button>
          ) : (
            <button
              type="submit"
              disabled={saving || !isEnrollmentComplete}
              className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Register Employee"}
            </button>
          )}
        </form>

        {/* Right: Directory with Full Profile/Schedule Editor, Re-Scan & Late Count */}
        <div className="space-y-3 border-t border-gray-200 pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <h2 className="text-sm font-semibold text-gray-900">
            Staff Directory ({records.length})
          </h2>

          {loadingList ? (
            <ListSkeleton rows={4} />
          ) : records.length === 0 ? (
            <p className="py-6 text-xs text-gray-400">
              No employees registered yet.
            </p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {records.map((rec) => {
                const emp = rec.employee;
                const isEditing = editingId === emp.id;

                return (
                  <li key={emp.id} className="space-y-2.5 py-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900">
                          {emp.full_name}{" "}
                          <span className="text-xs text-gray-400">
                            {emp.employee_code}
                          </span>
                        </p>
                        <p className="text-xs text-gray-500">
                          {emp.department} · {emp.hub_location}
                        </p>
                        <p className="mt-1 text-xs text-gray-700">
                          <span className="font-medium text-green-700">
                            {emp.shift_start.slice(0, 5)} –{" "}
                            {emp.shift_end.slice(0, 5)}
                          </span>{" "}
                          · {emp.working_days.join(", ")} (
                          {emp.working_days.length}d/wk)
                        </p>
                        <p className="mt-0.5 text-xs text-gray-500">
                          {emp.late_alert_exempt ? (
                            <span className="font-medium text-green-700">
                              Flexible timing · No late alerts
                            </span>
                          ) : (
                            <>
                              Late count:{" "}
                              <span
                                className={
                                  rec.lateCount > 0
                                    ? "font-semibold text-red-600"
                                    : "font-medium text-green-700"
                                }
                              >
                                {rec.lateCount} time
                                {rec.lateCount === 1 ? "" : "s"}
                              </span>{" "}
                              ({rec.punctualityPct}% on-time)
                            </>
                          )}
                          {(!emp.face_descriptors ||
                            emp.face_descriptors.length === 0) && (
                            <span className="ml-2 font-medium text-red-600">
                              · No face scan
                            </span>
                          )}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => handleStartRescan(emp)}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-green-700 hover:bg-green-50"
                          title="Re-scan face"
                        >
                          <ScanFace className="h-3.5 w-3.5" />
                          Re-Scan
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            isEditing
                              ? setEditingId(null)
                              : handleStartEditEmployee(rec)
                          }
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          {isEditing ? "Cancel" : "Edit"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeactivateTarget(emp)}
                          className="p-1.5 text-gray-400 hover:text-red-600"
                          title="Remove employee"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    {isEditing && (
                      <div className="space-y-3 border-l-2 border-green-600 pl-3 pt-1">
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Full Name
                            </label>
                            <input
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Phone
                            </label>
                            <input
                              type="tel"
                              value={editPhone}
                              onChange={(e) => setEditPhone(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Email
                            </label>
                            <input
                              type="email"
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Hub Location
                            </label>
                            <input
                              value={editHub}
                              onChange={(e) => setEditHub(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            />
                          </div>
                          <div className="sm:col-span-2">
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Department
                            </label>
                            <select
                              value={editDept}
                              onChange={(e) => setEditDept(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 bg-white px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            >
                              {DEPARTMENTS.map((dept) => (
                                <option key={dept} value={dept}>
                                  {dept}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Check-In Time
                            </label>
                            <input
                              type="time"
                              value={editStart}
                              onChange={(e) => setEditStart(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-gray-600">
                              Check-Out Time
                            </label>
                            <input
                              type="time"
                              value={editEnd}
                              onChange={(e) => setEditEnd(e.target.value)}
                              className="w-full rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs focus:border-green-600 focus:outline-none"
                            />
                          </div>
                        </div>

                        <div className="flex flex-wrap gap-1">
                          {ALL_WEEKDAYS.map((day) => {
                            const selected = editDays.includes(day);
                            return (
                              <button
                                key={day}
                                type="button"
                                onClick={() =>
                                  setEditDays((prev) =>
                                    toggleWeekday(prev, day)
                                  )
                                }
                                className={`rounded px-2 py-1 text-[11px] font-medium ${
                                  selected
                                    ? "bg-green-600 text-white"
                                    : "border border-gray-200 text-gray-600"
                                }`}
                              >
                                {day}
                              </button>
                            );
                          })}
                        </div>

                        <label className="flex cursor-pointer items-center gap-2 text-xs text-gray-700">
                          <input
                            type="checkbox"
                            checked={editLateExempt}
                            onChange={(e) => setEditLateExempt(e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-gray-300 text-green-600 accent-green-600"
                          />
                          <span>Flexible timing (exempt from late alerts)</span>
                        </label>

                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => void handleSaveEditEmployee(emp.id)}
                          className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50"
                        >
                          {savingEdit ? "Saving..." : "Save Changes"}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        title="Remove Employee?"
        description={
          deactivateTarget
            ? `Remove ${deactivateTarget.full_name} (${deactivateTarget.employee_code}) from active employees? Their face scan will be wiped while past attendance logs stay preserved for payroll.`
            : ""
        }
        confirmLabel="Remove Employee"
        variant="danger"
        busy={deactivating}
        onConfirm={() => void handleConfirmDeactivate()}
        onCancel={() => setDeactivateTarget(null)}
      />
    </div>
  );
}
