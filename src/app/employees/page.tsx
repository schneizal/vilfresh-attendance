"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  CheckCircle2,
  Loader2,
  Pencil,
  RotateCcw,
  ScanFace,
  SwitchCamera,
  Trash2,
  Video,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { EmployeeAvatar } from "@/components/EmployeeAvatar";
import { PageLoader } from "@/components/PageLoader";
import { ListSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import {
  playChimeTone,
  SuccessTickOverlay,
} from "@/components/SuccessTickOverlay";
import { useCameraDevices } from "@/hooks/useCameraDevices";
import {
  createEmployee,
  deactivateEmployee,
  listEmployeeLateRecords,
  listEmployees,
  updateEmployeeProfile,
} from "@/lib/attendanceService";
import { createAccountInvite, listProfiles } from "@/lib/authService";
import {
  captureFaceAvatarBlob,
  invalidateAvatarCache,
  resolveAvatarUrls,
  uploadEmployeeAvatar,
  type CapturedAvatar,
} from "@/lib/avatarService";
import {
  detectSingleFaceDescriptor,
  estimateVideoBrightness,
  findDuplicateEnrolledEmployee,
  loadFaceModels,
  type HeadPoseDirection,
} from "@/lib/faceRecognition";
import {
  ALL_WEEKDAYS,
  DEFAULT_WORKING_DAYS,
  HUB_LOCATIONS,
  type Employee,
  type EmployeeLateRecord,
  type Weekday,
} from "@/types/attendance";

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

function playCaptureChime(finalStep = false) {
  playChimeTone(finalStep ? 880 : 660, 0.18);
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
  const busyDetectRef = useRef<boolean>(false);
  const firstSideRef = useRef<"left" | "right" | null>(null);
  const cooldownUntilRef = useRef<number>(0);

  const { devices, selectedDeviceId, setSelectedDeviceId, refreshDevices } =
    useCameraDevices();

  const [records, setRecords] = useState<EmployeeLateRecord[]>([]);
  const [ownerEmpIds, setOwnerEmpIds] = useState<Set<string>>(new Set());
  const [ownerEmails, setOwnerEmails] = useState<Set<string>>(new Set());
  const [directorySearch, setDirectorySearch] = useState("");
  const [facingMode, setFacingMode] = useState<"user" | "environment">("user");
  const [lowLightWarn, setLowLightWarn] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [modelsReady, setModelsReady] = useState(false);
  const [cameraActive, setCameraActive] = useState(false);

  // Registration form
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [hubLocation, setHubLocation] = useState<string>(HUB_LOCATIONS[0]);
  const [shiftStart, setShiftStart] = useState("");
  const [shiftEnd, setShiftEnd] = useState("");
  const [workingDays, setWorkingDays] = useState<Weekday[]>([
    ...DEFAULT_WORKING_DAYS,
  ]);
  const [lateAlertExempt, setLateAlertExempt] = useState(false);

  // Inline full editor for existing employees (Admin / Owner)
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editEmail, setEditEmail] = useState("");
  const [editHub, setEditHub] = useState<string>(HUB_LOCATIONS[0]);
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
  const [capturedAvatar, setCapturedAvatar] = useState<CapturedAvatar | null>(
    null
  );
  const [directoryAvatars, setDirectoryAvatars] = useState<
    Record<string, string>
  >({});
  const [liveHint, setLiveHint] = useState<string>(
    "Start scan to auto-capture 4 face angles"
  );
  const [poseMatched, setPoseMatched] = useState(false);
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [manualBusy, setManualBusy] = useState(false);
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
      const [data, profilesData] = await Promise.all([
        listEmployeeLateRecords(),
        listProfiles().catch(() => []),
      ]);
      setRecords(data);
      const ids = new Set<string>();
      const emails = new Set<string>();
      for (const p of profilesData) {
        if (p.role === "owner") {
          if (p.employee_id) ids.add(p.employee_id);
          if (p.email) emails.add(p.email.toLowerCase());
        }
      }
      setOwnerEmpIds(ids);
      setOwnerEmails(emails);
      const paths = data
        .map((r) => r.employee.photo_url)
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        void resolveAvatarUrls(paths).then((resolved) => {
          setDirectoryAvatars((prev) => ({ ...prev, ...resolved }));
        });
      }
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
    setShowManualFallback(false);
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string, facing?: "user" | "environment") => {
      stopCamera();
      setFeedback(null);
      try {
        const chosenId = deviceId ?? selectedDeviceId;
        const chosenFacing = facing ?? facingMode;
        const videoConstraints: MediaTrackConstraints = chosenId
          ? {
              deviceId: { exact: chosenId },
              width: { ideal: 640 },
              height: { ideal: 480 },
            }
          : {
              facingMode: chosenFacing,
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
    [facingMode, refreshDevices, selectedDeviceId, stopCamera]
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
          const avatar = await captureFaceAvatarBlob(videoRef.current, box);
          setCapturedAvatar((prev) => {
            if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
            return avatar;
          });
        } catch {
          // Non-fatal
        }
      }

      const nextCount = currentStepIndex + 1;
      cooldownUntilRef.current = Date.now() + 650;
      playCaptureChime(nextCount >= ENROLLMENT_STEPS.length);
      setSamples((prev) => [...prev, descriptor]);
      setShowManualFallback(false);
      setLiveHint(
        nextCount >= ENROLLMENT_STEPS.length
          ? "Face scan complete"
          : `Captured ${currentStep.title}`
      );
    },
    [currentStep, currentStepIndex]
  );

  useEffect(() => {
    if (!cameraActive || !modelsReady || isEnrollmentComplete) {
      setShowManualFallback(false);
      return;
    }
    setShowManualFallback(false);
    const fallbackTimer = window.setTimeout(() => {
      setShowManualFallback(true);
    }, 4000);
    return () => window.clearTimeout(fallbackTimer);
  }, [cameraActive, currentStepIndex, isEnrollmentComplete, modelsReady]);

  const handleManualCapture = useCallback(async () => {
    if (!videoRef.current || !modelsReady || isEnrollmentComplete || manualBusy)
      return;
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
  }, [commitSample, isEnrollmentComplete, manualBusy, modelsReady]);

  useEffect(() => {
    if (!cameraActive || !modelsReady || isEnrollmentComplete || !currentStep) {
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
  }, [cameraActive, commitSample, currentStep, isEnrollmentComplete, modelsReady]);

  const handleResetScan = () => {
    setSamples([]);
    firstSideRef.current = null;
    cooldownUntilRef.current = 0;
    setShowManualFallback(false);
    setCapturedAvatar((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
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
      // Check for accidental duplicate face enrollment across active staff
      try {
        const existingEmps = await listEmployees();
        const duplicate = findDuplicateEnrolledEmployee(samples, existingEmps);
        if (duplicate) {
          setFeedback({
            type: "err",
            text: `This face closely matches already-registered employee ${duplicate.full_name} (${duplicate.employee_code}). Please verify before saving.`,
          });
          setSaving(false);
          return;
        }
      } catch {
        // Non-fatal if list check fails
      }

      const generatedCode = `VF-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      const created = await createEmployee({
        employee_code: generatedCode,
        full_name: fullName,
        phone,
        email,
        department: "Operations",
        hub_location: hubLocation,
        shift_start: shiftStart ? `${shiftStart}:00` : "06:00:00",
        shift_end: shiftEnd ? `${shiftEnd}:00` : "14:00:00",
        working_days: workingDays,
        late_alert_exempt: lateAlertExempt,
        face_descriptors: samples,
      });

      let avatarNote = "";
      if (capturedAvatar) {
        try {
          const avatarPath = await uploadEmployeeAvatar(
            created.id,
            capturedAvatar.blob,
            capturedAvatar.mimeType,
            capturedAvatar.ext
          );
          await updateEmployeeProfile(created.id, { photo_url: avatarPath });
          invalidateAvatarCache(avatarPath);
        } catch {
          avatarNote = " (avatar upload skipped — retry via Re-Scan)";
        }
      }

      let inviteNote = "";
      let inviteErrorMsg: string | null = null;
      if (email.trim()) {
        try {
          await createAccountInvite({
            email: email.trim(),
            full_name: fullName.trim(),
            role: "employee",
            employee_id: created.id,
          });
          inviteNote = " and mobile account authorized.";
        } catch (inviteErr) {
          inviteErrorMsg =
            inviteErr instanceof Error
              ? inviteErr.message
              : "Could not authorize mobile account invite.";
        }
      }

      setFullName("");
      setPhone("");
      setEmail("");
      setHubLocation(HUB_LOCATIONS[0]);
      setShiftStart("");
      setShiftEnd("");
      setLateAlertExempt(false);
      setSamples([]);
      setCapturedAvatar((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return null;
      });
      stopCamera();
      if (inviteErrorMsg) {
        setFeedback({
          type: "err",
          text: `Employee registered${avatarNote}, but mobile account invite failed: ${inviteErrorMsg}`,
        });
      } else {
        setFeedback({
          type: "ok",
          text: `Employee registered with schedule${inviteNote || "."}${avatarNote}`,
        });
      }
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
      try {
        const existingEmps = await listEmployees();
        const otherEmps = existingEmps.filter((e) => e.id !== rescanEmployee.id);
        const duplicate = findDuplicateEnrolledEmployee(samples, otherEmps);
        if (duplicate) {
          setFeedback({
            type: "err",
            text: `This face closely matches already-registered employee ${duplicate.full_name} (${duplicate.employee_code}). Please verify before saving.`,
          });
          setSaving(false);
          return;
        }
      } catch {
        // Non-fatal if list check fails
      }

      let avatarPath: string | undefined;
      if (capturedAvatar) {
        try {
          avatarPath = await uploadEmployeeAvatar(
            rescanEmployee.id,
            capturedAvatar.blob,
            capturedAvatar.mimeType,
            capturedAvatar.ext
          );
          invalidateAvatarCache(avatarPath);
        } catch {
          // Non-fatal; keep existing avatar if upload fails
        }
      }

      await updateEmployeeProfile(rescanEmployee.id, {
        face_descriptors: samples,
        ...(avatarPath ? { photo_url: avatarPath } : {}),
      });
      const targetName = rescanEmployee.full_name;
      setRescanEmployee(null);
      setSamples([]);
      setCapturedAvatar((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return null;
      });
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
    firstSideRef.current = null;
    cooldownUntilRef.current = 0;
    setShowManualFallback(false);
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
    setEditHub(rec.employee.hub_location || HUB_LOCATIONS[0]);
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
    if (!editLateExempt && (!editStart.trim() || !editEnd.trim())) {
      setFeedback({
        type: "err",
        text: "Check-In and Check-Out times are required unless Flexible timing is enabled.",
      });
      return;
    }
    setSavingEdit(true);
    setFeedback(null);
    try {
      const safeStart = editStart.trim() ? `${editStart.trim()}:00` : "06:00:00";
      const safeEnd = editEnd.trim() ? `${editEnd.trim()}:00` : "14:00:00";
      await updateEmployeeProfile(employeeId, {
        full_name: editName,
        phone: editPhone || null,
        email: editEmail || null,
        hub_location: editHub,
        shift_start: safeStart,
        shift_end: safeEnd,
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

  // Prevent flashing authenticated Registration form before redirect completes
  if (
    authLoading ||
    !profile ||
    (profile.role !== "owner" && profile.role !== "admin")
  ) {
    return <PageLoader />;
  }

  const filteredDirectory = records.filter((rec) => {
    const q = directorySearch.trim().toLowerCase();
    if (!q) return true;
    return (
      rec.employee.full_name.toLowerCase().includes(q) ||
      rec.employee.employee_code.toLowerCase().includes(q) ||
      rec.employee.hub_location.toLowerCase().includes(q) ||
      rec.employee.department.toLowerCase().includes(q)
    );
  });

  const progressPct = Math.round(
    (samples.length / ENROLLMENT_STEPS.length) * 100
  );
  const ringCircumference = 2 * Math.PI * 108;
  const ringOffset =
    ringCircumference - (progressPct / 100) * ringCircumference;

  return (
    <div className="animate-vf-in space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="vf-eyebrow">Team Onboarding</p>
          <h1 className="font-display mt-1 text-3xl font-medium tracking-tight text-ink">
            Staff Registration
          </h1>
          <p className="mt-0.5 text-sm text-ink-muted">
            Enroll employees, shifts &amp; 4-angle face profiles.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const next = facingMode === "user" ? "environment" : "user";
              setFacingMode(next);
              setSelectedDeviceId("");
              if (cameraActive) void startCamera("", next);
            }}
            className="vf-btn-ghost min-h-[38px] text-xs"
            title="Switch front/rear camera"
          >
            <SwitchCamera className="h-3.5 w-3.5 text-moss" />
            {facingMode === "user" ? "Front Cam" : "Rear Cam"}
          </button>

          <div className="flex min-h-[38px] items-center gap-1.5 rounded-full border border-line bg-white px-3 py-1.5 text-xs text-ink">
            <Video className="h-3.5 w-3.5 text-moss" />
            <select
              aria-label="Select preferred camera"
              value={selectedDeviceId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedDeviceId(nextId);
                if (cameraActive) void startCamera(nextId);
              }}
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
        </div>
      </div>

      {lowLightWarn && cameraActive && (
        <p className="rounded-xl border border-gold/40 bg-gold/10 px-4 py-2 text-xs font-medium text-[#7c5b14]">
          Low lighting detected — face a window or bright light for accurate enrollment.
        </p>
      )}

      {feedback && (
        <p
          role={feedback.type === "err" ? "alert" : "status"}
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
            feedback.type === "ok"
              ? "border-moss/25 bg-white text-forest shadow-sm"
              : "border-danger/25 bg-red-50/80 text-danger"
          }`}
        >
          {feedback.text}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Left: Stepped Enrollment Card */}
        <form onSubmit={handleSubmit} className="vf-card space-y-5 p-6">
          {!rescanEmployee && (
            <div className="border-b border-line pb-3">
              <p className="vf-eyebrow">01 · Employee Details</p>
            </div>
          )}
          {rescanEmployee ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-moss py-1 pl-3">
              <div>
                <p className="vf-eyebrow">
                  Re-Scanning Face
                </p>
                <p className="text-sm font-medium text-ink">
                  {rescanEmployee.full_name} ({rescanEmployee.employee_code})
                </p>
                <p className="text-xs text-ink-muted">
                  Capture 4 angles to update face profile.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setRescanEmployee(null);
                  setSamples([]);
                  setCapturedAvatar((prev) => {
                    if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
                    return null;
                  });
                  stopCamera();
                }}
                className="text-xs font-medium text-ink-soft hover:text-ink"
              >
                Cancel
              </button>
            </div>
          ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink-soft">
                Full Name
              </label>
              <input
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Ramesh Kumar"
                className="vf-input"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-ink-soft">
                Phone
              </label>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="vf-input"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-ink-soft">
                Email
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="ramesh@gmail.com"
                className="vf-input"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-ink-soft">
                Hub Location
              </label>
              <select
                required
                value={hubLocation}
                onChange={(e) => setHubLocation(e.target.value)}
                className="vf-input"
              >
                {HUB_LOCATIONS.map((hub) => (
                  <option key={hub} value={hub}>
                    {hub}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-ink-soft">
                Check-In {!lateAlertExempt && <span className="text-danger">*</span>}
              </label>
              <input
                type="time"
                required={!lateAlertExempt}
                disabled={lateAlertExempt}
                value={lateAlertExempt ? "" : shiftStart}
                onChange={(e) => setShiftStart(e.target.value)}
                className="vf-input disabled:opacity-50"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-ink-soft">
                Check-Out {!lateAlertExempt && <span className="text-danger">*</span>}
              </label>
              <input
                type="time"
                required={!lateAlertExempt}
                disabled={lateAlertExempt}
                value={lateAlertExempt ? "" : shiftEnd}
                onChange={(e) => setShiftEnd(e.target.value)}
                className="vf-input disabled:opacity-50"
              />
            </div>

            <div className="sm:col-span-2">
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-semibold text-ink-soft">
                  Working Days
                </label>
                <span className="text-xs font-medium text-moss">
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
                      className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                        selected
                          ? "bg-forest text-white"
                          : "bg-cream text-ink-soft hover:bg-cream-d"
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>
              <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
                <input
                  type="checkbox"
                  checked={lateAlertExempt}
                  onChange={(e) => setLateAlertExempt(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-line accent-forest"
                />
                <span>Flexible timing (exempt from late alerts)</span>
              </label>
            </div>
          </div>
          )}

          {/* Guided Face Scan Area */}
          <div className="space-y-4 border-t border-line pt-5">
            <div className="flex items-center justify-between">
              <span className="vf-eyebrow">
                02 · Face Scan ({samples.length}/{ENROLLMENT_STEPS.length})
              </span>

              <div className="flex items-center gap-2">
                {samples.length > 0 && (
                  <button
                    type="button"
                    onClick={handleResetScan}
                    className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted hover:text-ink"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Reset
                  </button>
                )}

                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={() => void startCamera()}
                    className="vf-btn-primary min-h-[36px] px-3.5 py-1.5 text-xs"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    Start Scan
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={stopCamera}
                    className="vf-btn-ghost min-h-[36px] px-3 py-1.5 text-xs"
                  >
                    Stop
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col items-center py-2">
              <div className="relative flex h-56 w-56 items-center justify-center">
                <div className="relative h-48 w-48 overflow-hidden rounded-full bg-cream-d">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className={`h-full w-full object-cover ${
                      facingMode === "user" ? "scale-x-[-1]" : ""
                    }`}
                  />
                  {!cameraActive && !isEnrollmentComplete && (
                    <div className="absolute inset-0 flex items-center justify-center text-xs text-ink-muted">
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

                {cameraActive && !isEnrollmentComplete && currentStep && (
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

                {isEnrollmentComplete && (
                  <div className="pointer-events-none absolute -bottom-1 flex items-center gap-1 rounded-full bg-forest px-3 py-1 text-xs font-medium text-white">
                    <CheckCircle2 className="h-3.5 w-3.5 text-gold-light" />
                    <span>Complete</span>
                  </div>
                )}
              </div>

              <p className="mt-3 text-center text-xs text-ink-soft">
                {!modelsReady && cameraActive ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-moss" />
                    Loading face models...
                  </span>
                ) : (
                  liveHint
                )}
              </p>

              {showManualFallback &&
                cameraActive &&
                modelsReady &&
                !isEnrollmentComplete && (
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

              {isEnrollmentComplete && capturedAvatar?.previewUrl && (
                <div className="mt-3 flex items-center gap-2.5 rounded-full border border-moss/25 bg-forest/5 px-3 py-1.5 text-xs">
                  <EmployeeAvatar
                    name={rescanEmployee?.full_name || fullName || "Staff"}
                    src={capturedAvatar.previewUrl}
                    size="xs"
                  />
                  <span className="font-semibold text-forest">
                    Profile avatar captured
                  </span>
                </div>
              )}

              <div className="mt-3 flex gap-4 text-xs">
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

          {rescanEmployee ? (
            <button
              type="button"
              disabled={saving || !isEnrollmentComplete}
              onClick={() => void handleSaveRescanFace()}
              className="vf-btn-primary w-full"
            >
              {saving ? "Saving..." : "Save New Face Scan"}
            </button>
          ) : (
            <button
              type="submit"
              disabled={saving || !isEnrollmentComplete}
              className="vf-btn-primary w-full"
            >
              {saving ? "Saving..." : "Register Employee"}
            </button>
          )}
        </form>

        {/* Right: Directory with Search, Profile/Schedule Editor, Re-Scan & Late Count */}
        <div className="vf-card space-y-4 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="vf-eyebrow">Directory</p>
              <h2 className="font-display text-2xl font-medium text-ink">
                Staff ({filteredDirectory.length})
              </h2>
            </div>
            <input
              aria-label="Search staff directory"
              value={directorySearch}
              onChange={(e) => setDirectorySearch(e.target.value)}
              placeholder="Search name, code, hub..."
              className="vf-input max-w-[200px] py-1.5 text-xs"
            />
          </div>

          {loadingList ? (
            <ListSkeleton rows={4} />
          ) : filteredDirectory.length === 0 ? (
            <p className="py-6 text-xs text-ink-muted">
              No matching employees found.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {filteredDirectory.map((rec) => {
                const emp = rec.employee;
                const isEditing = editingId === emp.id;
                const missingFace =
                  emp.has_face_scan === false ||
                  (emp.has_face_scan === undefined &&
                    (!emp.face_descriptors ||
                      emp.face_descriptors.length === 0));
                const isOwnerEmp =
                  ownerEmpIds.has(emp.id) ||
                  (emp.email
                    ? ownerEmails.has(emp.email.toLowerCase())
                    : false);
                const canManageEmp = profile.role === "owner" || !isOwnerEmp;

                return (
                  <li key={emp.id} className="space-y-2.5 py-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <EmployeeAvatar
                          name={emp.full_name}
                          src={
                            emp.photo_url
                              ? directoryAvatars[emp.photo_url]
                              : undefined
                          }
                          size="md"
                          className="mt-0.5"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-ink">
                            {emp.full_name}{" "}
                            <span className="text-xs font-normal text-ink-muted">
                              {emp.employee_code}
                            </span>
                          </p>
                          <p className="text-xs text-ink-muted">
                            {emp.department} · {emp.hub_location}
                          </p>
                          <p className="mt-1 text-xs text-ink-soft">
                            <span className="font-semibold text-forest">
                              {emp.shift_start.slice(0, 5)} –{" "}
                              {emp.shift_end.slice(0, 5)}
                            </span>{" "}
                            · {emp.working_days.join(", ")} (
                            {emp.working_days.length}d/wk)
                          </p>
                          <p className="mt-0.5 text-xs text-ink-muted">
                            {emp.late_alert_exempt ? (
                              <span className="font-medium text-moss">
                                Flexible timing · No late alerts
                              </span>
                            ) : (
                              <>
                                Late count:{" "}
                                <span
                                  className={
                                    rec.lateCount > 0
                                      ? "font-semibold text-danger"
                                      : "font-semibold text-forest"
                                  }
                                >
                                  {rec.lateCount} time
                                  {rec.lateCount === 1 ? "" : "s"}
                                </span>{" "}
                                ({rec.punctualityPct}% on-time)
                              </>
                            )}
                            {missingFace && (
                              <span className="ml-2 font-medium text-danger">
                                · No face scan
                              </span>
                            )}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        {canManageEmp ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleStartRescan(emp)}
                              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-moss hover:bg-cream"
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
                              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-ink-soft hover:bg-cream"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {isEditing ? "Cancel" : "Edit"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeactivateTarget(emp)}
                              className="p-1.5 text-ink-muted hover:text-danger"
                              title="Remove employee"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        ) : (
                          <span className="rounded-full bg-cream px-2.5 py-1 text-[11px] font-semibold text-ink-muted">
                            Owner
                          </span>
                        )}
                      </div>
                    </div>

                    {isEditing && (
                      <div className="space-y-3 border-l-2 border-moss pl-3 pt-1">
                        <div className="grid gap-2 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                              Full Name
                            </label>
                            <input
                              value={editName}
                              onChange={(e) => setEditName(e.target.value)}
                              className="vf-input py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                              Phone
                            </label>
                            <input
                              type="tel"
                              value={editPhone}
                              onChange={(e) => setEditPhone(e.target.value)}
                              className="vf-input py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                              Email
                            </label>
                            <input
                              type="email"
                              value={editEmail}
                              onChange={(e) => setEditEmail(e.target.value)}
                              className="vf-input py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                              Hub Location
                            </label>
                            <select
                              value={editHub}
                              onChange={(e) => setEditHub(e.target.value)}
                              className="vf-input py-1.5 text-xs"
                            >
                              {!HUB_LOCATIONS.includes(
                                editHub as (typeof HUB_LOCATIONS)[number]
                              ) &&
                                editHub && (
                                  <option value={editHub}>{editHub}</option>
                                )}
                              {HUB_LOCATIONS.map((hub) => (
                                <option key={hub} value={hub}>
                                  {hub}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                              Check-In Time
                            </label>
                            <input
                              type="time"
                              value={editStart}
                              onChange={(e) => setEditStart(e.target.value)}
                              className="vf-input py-1.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-ink-soft">
                              Check-Out Time
                            </label>
                            <input
                              type="time"
                              value={editEnd}
                              onChange={(e) => setEditEnd(e.target.value)}
                              className="vf-input py-1.5 text-xs"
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
                                className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${
                                  selected
                                    ? "bg-forest text-white"
                                    : "bg-cream text-ink-soft hover:bg-cream-d"
                                }`}
                              >
                                {day}
                              </button>
                            );
                          })}
                        </div>

                        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
                          <input
                            type="checkbox"
                            checked={editLateExempt}
                            onChange={(e) => setEditLateExempt(e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-line accent-forest"
                          />
                          <span>Flexible timing (exempt from late alerts)</span>
                        </label>

                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => void handleSaveEditEmployee(emp.id)}
                          className="vf-btn-primary min-h-[36px] px-4 py-1.5 text-xs"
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
