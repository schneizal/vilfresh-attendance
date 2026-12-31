import test from "node:test";
import assert from "node:assert/strict";

// Mirror pure logic helpers from src/lib/timeUtils.ts & src/lib/faceRecognition.ts
const IST_TIMEZONE = "Asia/Kolkata";

function formatIstTime(iso) {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(dt);
}

function toIstInputHHMM(iso) {
  if (!iso) return "";
  const dt = new Date(iso);
  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: IST_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
  return formatted === "24:00" ? "00:00" : formatted;
}

function addDaysToIsoDate(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(
    2,
    "0"
  )}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function toIstIso(dateStr, timeHHMM, nextDay = false) {
  const targetDate = nextDay ? addDaysToIsoDate(dateStr, 1) : dateStr;
  return new Date(`${targetDate}T${timeHHMM.trim().slice(0, 5)}:00+05:30`).toISOString();
}

function getScheduledShiftHours(shiftStart, shiftEnd) {
  const [sh = 6, sm = 0] = shiftStart.split(":").map(Number);
  const [eh = 14, em = 0] = shiftEnd.split(":").map(Number);
  let diffMins = eh * 60 + em - (sh * 60 + sm);
  if (diffMins <= 0) diffMins += 24 * 60;
  return diffMins / 60;
}

function sanitizeCsvCell(value) {
  const raw = value === null || value === undefined ? "" : String(value);
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

function euclideanDistance(a, b) {
  if (a.length !== b.length || a.length === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

function checkBasicLiveness(frame1, frame2) {
  const earDelta = Math.abs(frame1.eyeAspectRatio - frame2.eyeAspectRatio);
  const yawDelta = Math.abs(frame1.yawRatio - frame2.yawRatio);
  const pitchDelta = Math.abs(frame1.pitchRatio - frame2.pitchRatio);
  if (euclideanDistance(frame1.descriptor, frame2.descriptor) > 0.48) {
    return { live: false };
  }
  const blinked =
    earDelta > 0.018 ||
    frame1.eyeAspectRatio < 0.22 ||
    frame2.eyeAspectRatio < 0.22;
  const headTurned = yawDelta > 0.014 || pitchDelta > 0.014;
  return { live: blinked || headTurned };
}

function matchEmployeeFace(live, employees, threshold = 0.54, margin = 0.04) {
  let bestEmp;
  let best = Infinity;
  let second = Infinity;
  for (const emp of employees) {
    let empBest = Infinity;
    for (const d of emp.face_descriptors) {
      const dist = euclideanDistance(live, d);
      if (dist < empBest) empBest = dist;
    }
    if (empBest < best) {
      second = best;
      best = empBest;
      bestEmp = emp;
    } else if (empBest < second) {
      second = empBest;
    }
  }
  const within = Boolean(bestEmp && best <= threshold);
  const ambiguous = within && Number.isFinite(second) && second - best < margin;
  return { matched: within && !ambiguous, ambiguous, employee: within && !ambiguous ? bestEmp : undefined };
}

test("IST timezone round-trip has zero drift regardless of host TZ", () => {
  const iso = toIstIso("2026-12-26", "06:00");
  assert.equal(iso, "2026-12-26T00:30:00.000Z");
  assert.equal(toIstInputHHMM(iso), "06:00");
  assert.equal(toIstIso("2026-12-26", toIstInputHHMM(iso)), iso);
  assert.match(formatIstTime(iso).toLowerCase(), /6:00/);
});

test("Overnight shift supports +1 day checkout and 8h calculation", () => {
  assert.equal(getScheduledShiftHours("22:00:00", "06:00:00"), 8);
  const checkIn = toIstIso("2026-12-26", "22:00", false);
  const checkOut = toIstIso("2026-12-26", "06:00", true);
  assert.equal((new Date(checkOut) - new Date(checkIn)) / 3600000, 8);
});

test("CSV formula injection cells are neutralized with leading apostrophe", () => {
  assert.equal(
    sanitizeCsvCell('=HYPERLINK("http://evil.example","Click")'),
    `"'=HYPERLINK(""http://evil.example"",""Click"")"`
  );
  assert.equal(sanitizeCsvCell("+SUM(A1:A2)"), `"'` + `+SUM(A1:A2)"`);
  assert.equal(sanitizeCsvCell("Normal note"), `"Normal note"`);
});

test("Hardened liveness rejects static photo 2D tremor and accepts real blink/turn", () => {
  const base = { descriptor: [0, 0], eyeAspectRatio: 0.28, yawRatio: 0.5, pitchRatio: 0.45 };
  assert.equal(checkBasicLiveness(base, { ...base }).live, false);
  assert.equal(checkBasicLiveness(base, { ...base, eyeAspectRatio: 0.19 }).live, true);
  assert.equal(checkBasicLiveness(base, { ...base, yawRatio: 0.53 }).live, true);
  assert.equal(checkBasicLiveness(base, { ...base, descriptor: [1, 0], eyeAspectRatio: 0.19 }).live, false);
});

function checkLivenessSequence(frames) {
  if (frames.length < 2) return { live: false, reason: "Keep your face visible inside the frame." };
  const anchor = frames[0];
  let minEar = Infinity;
  let maxEar = -Infinity;
  let minYaw = Infinity;
  let maxYaw = -Infinity;
  let minPitch = Infinity;
  let maxPitch = -Infinity;
  for (const f of frames) {
    if (euclideanDistance(anchor.descriptor, f.descriptor) > 0.48) {
      return { live: false, reason: "Face changed during verification. Hold steady and retry." };
    }
    if (f.eyeAspectRatio < minEar) minEar = f.eyeAspectRatio;
    if (f.eyeAspectRatio > maxEar) maxEar = f.eyeAspectRatio;
    if (f.yawRatio < minYaw) minYaw = f.yawRatio;
    if (f.yawRatio > maxYaw) maxYaw = f.yawRatio;
    if (f.pitchRatio < minPitch) minPitch = f.pitchRatio;
    if (f.pitchRatio > maxPitch) maxPitch = f.pitchRatio;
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
  return { live: false, reason: "Liveness check: please blink or slightly turn your head (static photos are blocked)." };
}

test("Face match rejects ambiguous lookalikes inside margin", () => {
  const employees = [
    { id: "1", face_descriptors: [[0.2, 0]] },
    { id: "2", face_descriptors: [[0.23, 0]] },
  ];
  const res = matchEmployeeFace([0, 0], employees);
  assert.equal(res.matched, false);
  assert.equal(res.ambiguous, true);

  const clear = matchEmployeeFace([0, 0], [
    { id: "1", face_descriptors: [[0.2, 0]] },
    { id: "2", face_descriptors: [[0.45, 0]] },
  ]);
  assert.equal(clear.matched, true);
  assert.equal(clear.employee.id, "1");
});

test("Multi-frame liveness burst detects blink/turn and picks best frontal frame", () => {
  const neutral = { descriptor: [0, 0], eyeAspectRatio: 0.28, yawRatio: 0.5, pitchRatio: 0.45 };
  // Blink occurs on frame 3
  const blinkSeq = [
    neutral,
    { ...neutral, yawRatio: 0.51 },
    { ...neutral, eyeAspectRatio: 0.18, yawRatio: 0.56 },
  ];
  const blinkRes = checkLivenessSequence(blinkSeq);
  assert.equal(blinkRes.live, true);
  assert.equal(blinkRes.bestSample, blinkSeq[0]);

  // Subtle 3D yaw movement across 4 frames
  const yawSeq = [
    { ...neutral, yawRatio: 0.49 },
    { ...neutral, yawRatio: 0.50 },
    { ...neutral, yawRatio: 0.51 },
    { ...neutral, yawRatio: 0.52 },
  ];
  const yawRes = checkLivenessSequence(yawSeq);
  assert.equal(yawRes.live, true);
  assert.equal(yawRes.bestSample, yawSeq[1]);

  // Static / 2D-shifted photo across 4 frames (no blink or 3D angle change)
  const staticSeq = [
    neutral,
    { ...neutral },
    { ...neutral },
    { ...neutral },
  ];
  assert.equal(checkLivenessSequence(staticSeq).live, false);

  // Face swap mid-burst
  const swapSeq = [
    neutral,
    { ...neutral, descriptor: [0.9, 0.9], eyeAspectRatio: 0.18 },
  ];
  const swapRes = checkLivenessSequence(swapSeq);
  assert.equal(swapRes.live, false);
  assert.match(swapRes.reason, /Face changed/);
});

// --- Expanded QA unit tests for service/time/face edge cases ---

function getIstDateString(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "1970";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

function computeLateness(shiftStart, graceMinutes = 10, referenceDate, exempt = false) {
  if (exempt || graceMinutes < 0) {
    return { status: "present", lateMinutes: 0 };
  }
  const ref = referenceDate ?? new Date();
  const [hours = 6, minutes = 0] = shiftStart.split(":").map(Number);
  const hhmm = `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
  const istDateStr = getIstDateString(ref);
  let scheduledMs = new Date(toIstIso(istDateStr, hhmm, false)).getTime();

  if (scheduledMs - ref.getTime() > 12 * 60 * 60 * 1000) {
    scheduledMs = new Date(
      toIstIso(addDaysToIsoDate(istDateStr, -1), hhmm, false)
    ).getTime();
  }

  const diffMins = Math.floor((ref.getTime() - scheduledMs) / 60000);
  if (diffMins > graceMinutes) {
    return { status: "late", lateMinutes: diffMins };
  }
  return { status: "present", lateMinutes: 0 };
}

test("computeLateness handles IST shifts, grace boundary, exempt, and post-midnight overnight shift", () => {
  // 06:00 IST shift, 06:10 IST arrival with 10m grace -> present
  const onGrace = new Date("2026-12-26T06:10:00+05:30");
  assert.deepEqual(computeLateness("06:00:00", 10, onGrace, false), {
    status: "present",
    lateMinutes: 0,
  });

  // 06:11 IST arrival -> late 11m
  const lateDay = new Date("2026-12-26T06:11:00+05:30");
  assert.deepEqual(computeLateness("06:00:00", 10, lateDay, false), {
    status: "late",
    lateMinutes: 11,
  });

  // Exempt employee or negative grace -> always present
  assert.deepEqual(computeLateness("06:00:00", 10, lateDay, true), {
    status: "present",
    lateMinutes: 0,
  });
  assert.deepEqual(computeLateness("06:00:00", -1, lateDay, false), {
    status: "present",
    lateMinutes: 0,
  });

  // Overnight 22:00 IST shift, checking in after midnight at 00:15 IST (+1 day) -> 135m late
  const postMidnight = new Date("2026-12-27T00:15:00+05:30");
  assert.deepEqual(computeLateness("22:00:00", 10, postMidnight, false), {
    status: "late",
    lateMinutes: 135,
  });
});

function listIsoDatesBetween(startDate, endDate) {
  const dates = [];
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const cursor = new Date(Date.UTC(sy, (sm || 1) - 1, sd || 1));
  const end = new Date(Date.UTC(ey, (em || 1) - 1, ed || 1));
  if (cursor > end) return { dates, truncated: false };

  let guard = 0;
  while (cursor <= end && guard < 370) {
    const y = cursor.getUTCFullYear();
    const m = String(cursor.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cursor.getUTCDate()).padStart(2, "0");
    dates.push(`${y}-${m}-${d}`);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    guard += 1;
  }
  return { dates, truncated: cursor <= end };
}

function aggregatePayrollDay({ hub, remote, dateStr, todayIst, shiftHours }) {
  let uniquePresentDays = 0;
  let hubPresentDays = 0;
  let approvedRemoteDays = 0;
  let halfDays = 0;
  let missingCheckOutDays = 0;
  let timesLate = 0;
  let totalLateMinutes = 0;
  let totalHoursWorked = 0;
  let overtimeHours = 0;

  if (hub || remote) {
    uniquePresentDays += 1;
    let dayWorkedHours = 0;
    if (hub) {
      hubPresentDays += 1;
      if (hub.status === "half_day") halfDays += 1;
      if (hub.status === "late") {
        timesLate += 1;
        totalLateMinutes += hub.late_minutes ?? 0;
      }
      if (!hub.check_out_at && dateStr < todayIst) missingCheckOutDays += 1;
      if (hub.check_out_at) {
        dayWorkedHours += (new Date(hub.check_out_at) - new Date(hub.check_in_at)) / 3600000;
      }
    }
    if (remote) {
      approvedRemoteDays += 1;
      if (!hub && remote.status === "half_day") halfDays += 1;
      if (remote.status === "late") {
        timesLate += 1;
        totalLateMinutes += remote.late_minutes ?? 0;
      }
      if (!remote.check_out_at && dateStr < todayIst) missingCheckOutDays += 1;
      if (remote.check_out_at) {
        dayWorkedHours += (new Date(remote.check_out_at) - new Date(remote.check_in_at)) / 3600000;
      }
    }
    totalHoursWorked += dayWorkedHours;
    if (dayWorkedHours > shiftHours) overtimeHours += dayWorkedHours - shiftHours;
  }
  return {
    uniquePresentDays,
    hubPresentDays,
    approvedRemoteDays,
    halfDays,
    missingCheckOutDays,
    timesLate,
    totalLateMinutes,
    totalHoursWorked,
    overtimeHours,
  };
}

test("Payroll export truncates >370 days and aggregates hub+remote on same day without double-counting", () => {
  const shortRange = listIsoDatesBetween("2026-01-01", "2026-01-10");
  assert.equal(shortRange.dates.length, 10);
  assert.equal(shortRange.truncated, false);

  const longRange = listIsoDatesBetween("2025-01-01", "2026-12-31");
  assert.equal(longRange.dates.length, 370);
  assert.equal(longRange.truncated, true);
  assert.equal(longRange.dates[0], "2025-01-01");

  const agg = aggregatePayrollDay({
    dateStr: "2026-12-26",
    todayIst: "2026-12-31",
    shiftHours: 8,
    hub: {
      status: "late",
      late_minutes: 15,
      check_in_at: "2026-12-26T06:15:00+05:30",
      check_out_at: "2026-12-26T12:15:00+05:30", // 6h
    },
    remote: {
      status: "present",
      late_minutes: 0,
      check_in_at: "2026-12-26T13:00:00+05:30",
      check_out_at: "2026-12-26T17:00:00+05:30", // 4h
    },
  });
  assert.equal(agg.uniquePresentDays, 1);
  assert.equal(agg.hubPresentDays, 1);
  assert.equal(agg.approvedRemoteDays, 1);
  assert.equal(agg.timesLate, 1);
  assert.equal(agg.totalLateMinutes, 15);
  assert.equal(agg.totalHoursWorked, 10);
  assert.equal(agg.overtimeHours, 2);
});

function validateManualUpsertInput({
  attendance_date,
  check_in_time,
  check_out_time,
  next_day_checkout,
  todayIst,
}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(attendance_date)) {
    throw new Error("Invalid attendance date format.");
  }
  if (attendance_date > todayIst) {
    throw new Error("Cannot log or edit attendance for a future date.");
  }
  const checkInIso = toIstIso(attendance_date, check_in_time, false);
  const checkOutIso =
    check_out_time && check_out_time.trim()
      ? toIstIso(attendance_date, check_out_time, Boolean(next_day_checkout))
      : null;
  const checkInMs = new Date(checkInIso).getTime();
  if (Number.isNaN(checkInMs)) throw new Error("Invalid check-in time.");
  if (checkOutIso) {
    const checkOutMs = new Date(checkOutIso).getTime();
    if (Number.isNaN(checkOutMs)) throw new Error("Invalid check-out time.");
    if (checkOutMs <= checkInMs) {
      throw new Error("Check-out time must be after check-in time (enable Overnight +1 day for night shifts).");
    }
    if ((checkOutMs - checkInMs) / 3600000 > 24) {
      throw new Error("Shift duration cannot exceed 24 hours.");
    }
  }
  return { checkInIso, checkOutIso };
}

test("Manual upsert validation rejects bad dates, future dates, inverted times, and >24h shifts", () => {
  assert.throws(
    () =>
      validateManualUpsertInput({
        attendance_date: "26-12-2026",
        check_in_time: "06:00",
        todayIst: "2026-12-31",
      }),
    /Invalid attendance date/
  );
  assert.throws(
    () =>
      validateManualUpsertInput({
        attendance_date: "2027-01-01",
        check_in_time: "06:00",
        todayIst: "2026-12-31",
      }),
    /future date/
  );
  assert.throws(
    () =>
      validateManualUpsertInput({
        attendance_date: "2026-12-26",
        check_in_time: "22:00",
        check_out_time: "06:00",
        next_day_checkout: false,
        todayIst: "2026-12-31",
      }),
    /after check-in time/
  );
  assert.throws(
    () =>
      validateManualUpsertInput({
        attendance_date: "2026-12-26",
        check_in_time: "06:00",
        check_out_time: "07:00",
        next_day_checkout: true,
        todayIst: "2026-12-31",
      }),
    /exceed 24 hours/
  );
  const validOvernight = validateManualUpsertInput({
    attendance_date: "2026-12-26",
    check_in_time: "22:00",
    check_out_time: "06:00",
    next_day_checkout: true,
    todayIst: "2026-12-31",
  });
  assert.equal(validOvernight.checkOutIso, "2026-12-27T00:30:00.000Z");
});

function resolveOfflinePunchAction({ employeeId, timestamp, queue, recentOnline }) {
  const punchDateIst = getIstDateString(new Date(timestamp));
  const itemTs = new Date(timestamp).getTime();
  const recentQueued = queue.some(
    (q) =>
      q.employee_id === employeeId &&
      Math.abs(itemTs - new Date(q.recorded_at).getTime()) < 5 * 60 * 1000
  );
  if (recentQueued) return "cooldown";

  const yesterdayIst = addDaysToIsoDate(punchDateIst, -1);
  const hasOnlineOpenCheckIn =
    recentOnline?.state === "checked_in" &&
    (recentOnline.date === punchDateIst ||
      (recentOnline.date === yesterdayIst &&
        itemTs - new Date(recentOnline.at).getTime() <= 18 * 3600 * 1000));
  const hasOnlineCompleted =
    recentOnline?.state === "completed" && recentOnline.date === punchDateIst;

  const queuedSameShiftCount = queue.filter((q) => {
    const qDate = getIstDateString(new Date(q.recorded_at));
    return (
      q.employee_id === employeeId &&
      (qDate === punchDateIst ||
        (qDate === yesterdayIst &&
          itemTs - new Date(q.recorded_at).getTime() <= 18 * 3600 * 1000))
    );
  }).length;

  const totalPunches =
    (hasOnlineCompleted ? 2 : hasOnlineOpenCheckIn ? 1 : 0) + queuedSameShiftCount;
  if (totalPunches >= 2) return "already_completed";
  return totalPunches === 1 ? "check_out" : "check_in";
}

test("Offline kiosk queue resolves check_in, cooldown, check_out (incl. overnight), and already_completed", () => {
  const emp = "emp-1";
  assert.equal(
    resolveOfflinePunchAction({
      employeeId: emp,
      timestamp: "2026-12-26T06:00:00+05:30",
      queue: [],
      recentOnline: undefined,
    }),
    "check_in"
  );

  // Within 5 min -> cooldown
  assert.equal(
    resolveOfflinePunchAction({
      employeeId: emp,
      timestamp: "2026-12-26T06:03:00+05:30",
      queue: [{ employee_id: emp, recorded_at: "2026-12-26T06:00:00+05:30" }],
      recentOnline: undefined,
    }),
    "cooldown"
  );

  // 8h later -> check_out
  assert.equal(
    resolveOfflinePunchAction({
      employeeId: emp,
      timestamp: "2026-12-26T14:00:00+05:30",
      queue: [{ employee_id: emp, recorded_at: "2026-12-26T06:00:00+05:30" }],
      recentOnline: undefined,
    }),
    "check_out"
  );

  // Online overnight check-in at 22:00, offline checkout at 06:00 next day -> check_out
  assert.equal(
    resolveOfflinePunchAction({
      employeeId: emp,
      timestamp: "2026-12-27T06:00:00+05:30",
      queue: [],
      recentOnline: {
        state: "checked_in",
        date: "2026-12-26",
        at: "2026-12-26T22:00:00+05:30",
      },
    }),
    "check_out"
  );

  // 3rd punch -> already_completed
  assert.equal(
    resolveOfflinePunchAction({
      employeeId: emp,
      timestamp: "2026-12-26T18:00:00+05:30",
      queue: [
        { employee_id: emp, recorded_at: "2026-12-26T06:00:00+05:30" },
        { employee_id: emp, recorded_at: "2026-12-26T14:00:00+05:30" },
      ],
      recentOnline: undefined,
    }),
    "already_completed"
  );
});

const MIN_FACE_SIZE_RATIO = 0.12;
function acceptsFaceSize(faceSizeRatio, minRatio = MIN_FACE_SIZE_RATIO) {
  return faceSizeRatio >= minRatio;
}

test("Face size ratio gate rejects tiny distant faces (<0.12) and accepts close faces", () => {
  assert.equal(MIN_FACE_SIZE_RATIO, 0.12);
  assert.equal(acceptsFaceSize(0.08), false);
  assert.equal(acceptsFaceSize(0.119), false);
  assert.equal(acceptsFaceSize(0.12), true);
  assert.equal(acceptsFaceSize(0.28), true);

  // Verify ratio calculation against shorter video dimension (e.g. 1280x720 -> 720)
  const shorterDim = Math.min(1280, 720);
  assert.equal(acceptsFaceSize(80 / shorterDim), false); // 0.111 < 0.12
  assert.equal(acceptsFaceSize(90 / shorterDim), true);  // 0.125 >= 0.12
});

// --- Additional thorough tests for timeUtils, computeLateness, payroll export, and manual upsert ---

function getIstFirstOfMonthString(date = new Date()) {
  const iso = getIstDateString(date);
  return `${iso.slice(0, 7)}-01`;
}

function getIstGreeting(date = new Date()) {
  const hourStr = new Intl.DateTimeFormat("en-GB", {
    timeZone: IST_TIMEZONE,
    hour: "2-digit",
    hour12: false,
  }).format(date);
  const hour = Number(hourStr);
  if (hour < 12) return "Good Morning";
  if (hour < 17) return "Good Afternoon";
  return "Good Evening";
}

function computeWorkedHours(checkInIso, checkOutIso) {
  if (!checkInIso || !checkOutIso) return 0;
  const diffMs = new Date(checkOutIso).getTime() - new Date(checkInIso).getTime();
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 0;
  return Number((diffMs / 3600000).toFixed(2));
}

test("timeUtils helpers handle IST boundaries, worked hours, greetings, and CSV neutralization", () => {
  // 2026-12-31T19:00:00.000Z is 2027-01-01 00:30 IST
  const utcNewYearsEve = new Date("2026-12-31T19:00:00.000Z");
  assert.equal(getIstDateString(utcNewYearsEve), "2027-01-01");
  assert.equal(getIstFirstOfMonthString(utcNewYearsEve), "2027-01-01");
  assert.equal(getIstGreeting(utcNewYearsEve), "Good Morning");

  // Afternoon (12:00 IST = 06:30Z) and Evening (17:00 IST = 11:30Z)
  assert.equal(getIstGreeting(new Date("2026-12-26T06:30:00.000Z")), "Good Afternoon");
  assert.equal(getIstGreeting(new Date("2026-12-26T11:30:00.000Z")), "Good Evening");

  // Midnight IST formatting
  assert.equal(toIstInputHHMM("2026-12-26T18:30:00.000Z"), "00:00");
  assert.equal(toIstInputHHMM(null), "");
  assert.equal(formatIstTime(null), "—");
  assert.equal(formatIstTime("not-a-date"), "—");

  // Date arithmetic across leap year & year boundaries
  assert.equal(addDaysToIsoDate("2024-02-28", 1), "2024-02-29");
  assert.equal(addDaysToIsoDate("2026-12-31", 1), "2027-01-01");
  assert.equal(addDaysToIsoDate("2026-01-01", -1), "2025-12-31");

  // Scheduled shift hours & worked hours
  assert.equal(getScheduledShiftHours("06:00", "14:00"), 8);
  assert.equal(getScheduledShiftHours("06:00", "06:00"), 24);
  assert.equal(computeWorkedHours("2026-12-26T00:30:00.000Z", "2026-12-26T09:00:00.000Z"), 8.5);
  assert.equal(computeWorkedHours("2026-12-26T09:00:00.000Z", "2026-12-26T00:30:00.000Z"), 0);
  assert.equal(computeWorkedHours(null, "2026-12-26T09:00:00.000Z"), 0);

  // CSV formula injection prefixes: =, +, -, @, \t, \r and embedded quotes
  assert.equal(sanitizeCsvCell(null), `""`);
  assert.equal(sanitizeCsvCell(undefined), `""`);
  assert.equal(sanitizeCsvCell("-1+1"), `"'-1+1"`);
  assert.equal(sanitizeCsvCell("@SUM(A1)"), `"'@SUM(A1)"`);
  assert.equal(sanitizeCsvCell("\tcmd"), `"'\tcmd"`);
  assert.equal(sanitizeCsvCell("\rcmd"), `"'\rcmd"`);
  assert.equal(sanitizeCsvCell('Say "Hi"'), `"Say ""Hi"""`);
});

test("computeLateness uses IST regardless of UTC/foreign timestamps and handles pre/post-midnight shifts", () => {
  // UTC timestamp 2026-12-26T00:45:00.000Z == 06:15 IST -> 15m late for 06:00 shift
  assert.deepEqual(
    computeLateness("06:00:00", 10, new Date("2026-12-26T00:45:00.000Z"), false),
    { status: "late", lateMinutes: 15 }
  );

  // Early arrival 05:45 IST (00:15Z) -> present
  assert.deepEqual(
    computeLateness("06:00:00", 10, new Date("2026-12-26T00:15:00.000Z"), false),
    { status: "present", lateMinutes: 0 }
  );

  // Pre-midnight overnight shift: 22:00 IST shift, 22:05 IST arrival -> present
  assert.deepEqual(
    computeLateness("22:00:00", 10, new Date("2026-12-26T22:05:00+05:30"), false),
    { status: "present", lateMinutes: 0 }
  );

  // Pre-midnight overnight shift: 22:00 IST shift, 22:15 IST arrival -> 15m late
  assert.deepEqual(
    computeLateness("22:00:00", 10, new Date("2026-12-26T22:15:00+05:30"), false),
    { status: "late", lateMinutes: 15 }
  );

  // Post-midnight overnight shift: 23:00 IST shift, 00:05 IST next day -> 65m late
  assert.deepEqual(
    computeLateness("23:00:00", 10, new Date("2026-12-27T00:05:00+05:30"), false),
    { status: "late", lateMinutes: 65 }
  );
});

function buildPayrollSummaryForTest({
  startDate,
  endDate,
  todayIst,
  employees,
  hubLogs,
  remoteLogs,
  leaves,
}) {
  if (startDate > endDate) {
    throw new Error("From Date must be on or before To Date.");
  }
  const activeLogEmpIds = new Set([
    ...hubLogs.map((l) => l.employee_id),
    ...remoteLogs.map((l) => l.employee_id),
    ...leaves.filter((l) => l.scope === "employee" && l.employee_id).map((l) => l.employee_id),
  ]);
  const filteredEmployees = employees.filter((e) => e.is_active || activeLogEmpIds.has(e.id));
  const { dates: allDates, truncated } = listIsoDatesBetween(startDate, endDate);
  const warning = truncated
    ? "Date range exceeds 370 days and was truncated to the first 370 days."
    : undefined;
  const companyHolidayDates = new Set(
    leaves.filter((l) => l.scope === "company").map((l) => l.leave_date)
  );
  const hubByEmpDate = new Map(hubLogs.map((l) => [`${l.employee_id}:${l.attendance_date}`, l]));
  const remoteByEmpDate = new Map(remoteLogs.map((l) => [`${l.employee_id}:${l.attendance_date}`, l]));
  const leaveByEmpDate = new Map(
    leaves
      .filter((l) => l.scope === "employee" && l.employee_id)
      .map((l) => [`${l.employee_id}:${l.leave_date}`, l])
  );

  const summary = filteredEmployees.map((emp) => {
    const shiftHours = getScheduledShiftHours(emp.shift_start, emp.shift_end);
    const joinDateIst = emp.created_at ? getIstDateString(new Date(emp.created_at)) : startDate;
    let scheduledDays = 0;
    let uniquePresentDays = 0;
    let hubPresentDays = 0;
    let approvedRemoteDays = 0;
    let halfDays = 0;
    let paidLeaveOrHolidayDays = 0;
    let unpaidLeaveDays = 0;
    let absentDays = 0;
    let missingCheckOutDays = 0;

    for (const dateStr of allDates) {
      const [y, m, d] = dateStr.split("-").map(Number);
      const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
        new Date(y, (m || 1) - 1, d || 1).getDay()
      ];
      const isScheduled = emp.working_days.includes(weekday);
      const isBeforeJoin = dateStr < joinDateIst;
      const isFuture = dateStr > todayIst;
      if (isScheduled && !isBeforeJoin && !isFuture) scheduledDays += 1;

      const key = `${emp.id}:${dateStr}`;
      const hub = hubByEmpDate.get(key);
      const remote = remoteByEmpDate.get(key);
      const empLeave = leaveByEmpDate.get(key);
      const isHoliday = companyHolidayDates.has(dateStr);

      if (hub || remote) {
        uniquePresentDays += 1;
        if (hub) {
          hubPresentDays += 1;
          if (hub.status === "half_day") halfDays += 1;
          if (!hub.check_out_at && dateStr < todayIst) missingCheckOutDays += 1;
        }
        if (remote) {
          approvedRemoteDays += 1;
          if (!hub && remote.status === "half_day") halfDays += 1;
          if (!remote.check_out_at && dateStr < todayIst) missingCheckOutDays += 1;
        }
      } else if (isBeforeJoin || isFuture) {
        continue;
      } else if (isHoliday) {
        if (isScheduled) paidLeaveOrHolidayDays += 1;
      } else if (empLeave) {
        if (empLeave.leave_type === "unpaid_leave") {
          if (isScheduled) unpaidLeaveDays += 1;
        } else {
          if (isScheduled) paidLeaveOrHolidayDays += 1;
        }
      } else if (isScheduled && emp.is_active) {
        absentDays += 1;
      }
    }

    const payableDays = Number(
      Math.max(0, uniquePresentDays + paidLeaveOrHolidayDays - halfDays * 0.5).toFixed(1)
    );
    return {
      employeeCode: emp.employee_code,
      scheduledDays,
      hubPresentDays,
      approvedRemoteDays,
      halfDays,
      paidLeaveOrHolidayDays,
      unpaidLeaveDays,
      absentDays,
      missingCheckOutDays,
      payableDays,
      shiftHours,
    };
  });

  return { summary, truncated, warning };
}

test("buildPayrollExportData validates date order, emits 370-day truncation warning, and computes payableDays", () => {
  assert.throws(
    () =>
      buildPayrollSummaryForTest({
        startDate: "2026-12-31",
        endDate: "2026-12-01",
        todayIst: "2026-12-31",
        employees: [],
        hubLogs: [],
        remoteLogs: [],
        leaves: [],
      }),
    /From Date must be on or before To Date/
  );

  // Exactly 370 days -> not truncated, no warning
  const exact370 = buildPayrollSummaryForTest({
    startDate: "2026-01-01",
    endDate: "2027-01-05",
    todayIst: "2027-01-10",
    employees: [],
    hubLogs: [],
    remoteLogs: [],
    leaves: [],
  });
  assert.equal(exact370.truncated, false);
  assert.equal(exact370.warning, undefined);

  // >370 days -> truncated: true + warning string
  const over370 = buildPayrollSummaryForTest({
    startDate: "2025-01-01",
    endDate: "2026-12-31",
    todayIst: "2026-12-31",
    employees: [],
    hubLogs: [],
    remoteLogs: [],
    leaves: [],
  });
  assert.equal(over370.truncated, true);
  assert.match(over370.warning, /exceeds 370 days/);

  // Payable days, hub+remote half-day dedup, leaves, holidays, missing checkout, inactive preservation
  const res = buildPayrollSummaryForTest({
    startDate: "2026-12-21", // Mon
    endDate: "2026-12-26",   // Sat
    todayIst: "2026-12-26",
    employees: [
      {
        id: "e1",
        employee_code: "VF-101",
        is_active: true,
        shift_start: "06:00:00",
        shift_end: "14:00:00",
        working_days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
        created_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "e2",
        employee_code: "VF-102",
        is_active: false, // inactive with NO logs -> excluded
        shift_start: "06:00:00",
        shift_end: "14:00:00",
        working_days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    hubLogs: [
      // Mon 21: hub present + remote half_day on same day -> 1 unique day, 0 halfDays
      { employee_id: "e1", attendance_date: "2026-12-21", status: "present", check_out_at: "2026-12-21T08:30:00Z" },
      // Tue 22: hub half_day with missing checkout on past date
      { employee_id: "e1", attendance_date: "2026-12-22", status: "half_day", check_out_at: null },
      // Sat 26 (todayIst): open check-in should NOT count as missingCheckOutDays
      { employee_id: "e1", attendance_date: "2026-12-26", status: "present", check_out_at: null },
    ],
    remoteLogs: [
      { employee_id: "e1", attendance_date: "2026-12-21", status: "half_day", check_out_at: "2026-12-21T10:00:00Z" },
    ],
    leaves: [
      // Wed 23: company holiday
      { scope: "company", leave_date: "2026-12-23", leave_type: "holiday" },
      // Thu 24: unpaid leave
      { scope: "employee", employee_id: "e1", leave_date: "2026-12-24", leave_type: "unpaid_leave" },
      // Fri 25: absent
    ],
  });

  assert.equal(res.summary.length, 1);
  const s = res.summary[0];
  assert.equal(s.scheduledDays, 6);
  assert.equal(s.hubPresentDays, 3);
  assert.equal(s.approvedRemoteDays, 1);
  assert.equal(s.halfDays, 1);
  assert.equal(s.paidLeaveOrHolidayDays, 1);
  assert.equal(s.unpaidLeaveDays, 1);
  assert.equal(s.absentDays, 1);
  assert.equal(s.missingCheckOutDays, 1);
  // 3 uniquePresentDays + 1 paidHoliday - 0.5 halfDay = 3.5
  assert.equal(s.payableDays, 3.5);
});

test("manualUpsertAttendanceLog validation handles exact 24h shift, check-in only, and invalid times", () => {
  // Exact 24h shift (06:00 to 06:00 next day) is allowed
  const exact24 = validateManualUpsertInput({
    attendance_date: "2026-12-26",
    check_in_time: "06:00",
    check_out_time: "06:00",
    next_day_checkout: true,
    todayIst: "2026-12-31",
  });
  assert.equal(
    (new Date(exact24.checkOutIso) - new Date(exact24.checkInIso)) / 3600000,
    24
  );

  // Check-in only (whitespace check_out_time) is allowed
  const checkInOnly = validateManualUpsertInput({
    attendance_date: "2026-12-26",
    check_in_time: "06:00",
    check_out_time: "   ",
    todayIst: "2026-12-31",
  });
  assert.equal(checkInOnly.checkOutIso, null);

  // Invalid check-in time throws
  assert.throws(
    () =>
      validateManualUpsertInput({
        attendance_date: "2026-12-26",
        check_in_time: "99:99",
        todayIst: "2026-12-31",
      }),
    /Invalid time value|Invalid check-in time/
  );
});
