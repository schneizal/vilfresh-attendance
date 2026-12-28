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
  if (euclideanDistance(frame1.descriptor, frame2.descriptor) > 0.42) {
    return { live: false };
  }
  const blinked =
    earDelta > 0.03 ||
    frame1.eyeAspectRatio < 0.21 ||
    frame2.eyeAspectRatio < 0.21;
  const headTurned = yawDelta > 0.024 || pitchDelta > 0.024;
  return { live: blinked || headTurned };
}

function matchEmployeeFace(live, employees, threshold = 0.48, margin = 0.055) {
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
    if (euclideanDistance(anchor.descriptor, f.descriptor) > 0.44) {
      return { live: false, reason: "Face changed during verification. Hold steady and retry." };
    }
    if (f.eyeAspectRatio < minEar) minEar = f.eyeAspectRatio;
    if (f.eyeAspectRatio > maxEar) maxEar = f.eyeAspectRatio;
    if (f.yawRatio < minYaw) minYaw = f.yawRatio;
    if (f.yawRatio > maxYaw) maxYaw = f.yawRatio;
    if (f.pitchRatio < minPitch) minPitch = f.pitchRatio;
    if (f.pitchRatio > maxPitch) maxPitch = f.pitchRatio;
  }
  const blinked = maxEar - minEar > 0.028 || minEar < 0.21;
  const headTurned = maxYaw - minYaw > 0.022 || maxPitch - minPitch > 0.022;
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
