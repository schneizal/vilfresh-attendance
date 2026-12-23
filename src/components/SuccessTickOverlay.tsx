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
      className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-white/90 px-4 text-center backdrop-blur-[2px] transition-opacity duration-200"
    >
      <div
        className={`flex items-center justify-center rounded-full bg-green-600 text-white shadow-sm ${
          compact ? "h-14 w-14" : "h-20 w-20"
        }`}
      >
        <Check
          className={compact ? "h-8 w-8 stroke-[3]" : "h-11 w-11 stroke-[3]"}
        />
      </div>
      <p
        className={`mt-3 font-bold text-gray-900 ${
          compact ? "text-sm" : "text-xl"
        }`}
      >
        {title}
      </p>
      {subtitle && (
        <p
          className={`mt-1 max-w-xs text-gray-600 ${
            compact ? "text-[11px]" : "text-sm"
          }`}
        >
          {subtitle}
        </p>
      )}
    </div>
  );
}

export function playSuccessChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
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
