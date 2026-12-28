"use client";

import { Check } from "lucide-react";

interface SuccessTickOverlayProps {
  title: string;
  subtitle?: string;
  compact?: boolean;
}

export function SuccessTickOverlay({
  title,
  subtitle,
  compact = false,
}: SuccessTickOverlayProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="animate-vf-in absolute inset-0 z-20 flex flex-col items-center justify-center bg-cream/92 px-4 text-center backdrop-blur-[3px]"
    >
      <div
        className={`animate-vf-pop flex items-center justify-center rounded-full bg-forest text-gold-light shadow-lg ${
          compact ? "h-14 w-14" : "h-20 w-20"
        }`}
      >
        <Check
          className={compact ? "h-8 w-8 stroke-[3]" : "h-11 w-11 stroke-[3]"}
        />
      </div>
      <p
        className={`font-display mt-3 font-medium text-forest ${
          compact ? "text-base" : "text-2xl"
        }`}
      >
        {title}
      </p>
      {subtitle && (
        <p
          className={`mt-1 max-w-xs text-ink-soft ${
            compact ? "text-[11px]" : "text-sm"
          }`}
        >
          {subtitle}
        </p>
      )}
    </div>
  );
}

// Shared singleton AudioContext avoids the ~6-context browser limit leak on busy kiosks
let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playChimeTone(freq = 660, duration = 0.18) {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch {
    // Ignore audio restrictions
  }
}

export function playSuccessChime() {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(587.33, now); // D5
    osc1.frequency.setValueAtTime(880, now + 0.11); // A5
    gain1.gain.setValueAtTime(0.1, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.3);
  } catch {
    // Ignore audio restrictions
  }
}
