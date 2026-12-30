"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Download, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface Window {
    __vfDeferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

export function InstallAppButton({ dark = false }: { dark?: boolean }) {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    if (typeof window === "undefined") return;

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .catch(() => {});
    }

    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone ===
        true;
    if (standalone) {
      setIsInstalled(true);
    }

    // Grab any install prompt captured before React hydrated
    if (window.__vfDeferredInstallPrompt) {
      setDeferredPrompt(window.__vfDeferredInstallPrompt);
    }

    const syncEarlyPrompt = () => {
      if (window.__vfDeferredInstallPrompt) {
        setDeferredPrompt(window.__vfDeferredInstallPrompt);
      }
    };

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      const promptEvent = e as BeforeInstallPromptEvent;
      window.__vfDeferredInstallPrompt = promptEvent;
      setDeferredPrompt(promptEvent);
    };

    const handleAppInstalled = () => {
      window.__vfDeferredInstallPrompt = null;
      setIsInstalled(true);
      setDeferredPrompt(null);
      setShowGuide(false);
    };

    window.addEventListener("vf-install-prompt-ready", syncEarlyPrompt);
    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("vf-app-installed", handleAppInstalled);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("vf-install-prompt-ready", syncEarlyPrompt);
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
      window.removeEventListener("vf-app-installed", handleAppInstalled);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  useEffect(() => {
    if (!showGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowGuide(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showGuide]);

  if (isInstalled) return null;

  const handleClick = async () => {
    const promptEvent =
      deferredPrompt ??
      (typeof window !== "undefined"
        ? window.__vfDeferredInstallPrompt
        : null);

    if (promptEvent) {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      window.__vfDeferredInstallPrompt = null;
      setDeferredPrompt(null);
      if (choice.outcome === "accepted") {
        setIsInstalled(true);
      }
      return;
    }

    setShowGuide(true);
  };

  const modal =
    showGuide && mounted
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="install-app-title"
            onClick={() => setShowGuide(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="animate-vf-in vf-card w-full max-w-sm space-y-4 p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="vf-eyebrow">Quick Access</p>
                  <h2
                    id="install-app-title"
                    className="font-display mt-1 text-xl font-medium text-ink"
                  >
                    Install VilFresh App
                  </h2>
                </div>
                <button
                  type="button"
                  aria-label="Close install instructions"
                  onClick={() => setShowGuide(false)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-cream-d text-ink-soft transition hover:bg-cream-dd hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs leading-relaxed text-ink-soft">
                <div className="rounded-xl bg-cream/70 p-3">
                  <p className="font-semibold text-ink">Android (Chrome)</p>
                  <p className="mt-0.5">
                    Tap <strong>⋮ menu</strong> → <strong>Install app</strong>.
                  </p>
                </div>
                <div className="rounded-xl bg-cream/70 p-3">
                  <p className="font-semibold text-ink">
                    iPhone / iPad (Safari)
                  </p>
                  <p className="mt-0.5">
                    Tap <strong>Share</strong> →{" "}
                    <strong>Add to Home Screen</strong>.
                  </p>
                </div>
                <div className="rounded-xl bg-cream/70 p-3">
                  <p className="font-semibold text-ink">Windows / Mac</p>
                  <p className="mt-0.5">
                    Click the install icon in the right side of the browser
                    address bar.
                  </p>
                </div>
                <p className="px-1 text-[11px] text-ink-muted">
                  If VilFresh is already installed on this device, open it from
                  your apps or home screen.
                </p>
              </div>

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="vf-btn-primary w-full"
              >
                Got It
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={`inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/50 ${
          dark
            ? "border border-white/25 bg-white/5 text-cream hover:bg-white/15"
            : "border border-moss/30 bg-white text-forest hover:bg-cream-d"
        }`}
      >
        <Download className="h-3.5 w-3.5" />
        <span>Install</span>
      </button>

      {modal}
    </>
  );
}
