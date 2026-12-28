"use client";

import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function InstallAppButton({ dark = false }: { dark?: boolean }) {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .catch(() => {});
    }

    if (window.matchMedia("(display-mode: standalone)").matches) {
      setIsInstalled(true);
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstall);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstall);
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
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === "accepted") {
        setIsInstalled(true);
      }
      setDeferredPrompt(null);
    } else {
      setShowGuide(true);
    }
  };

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

      {showGuide && (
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
                <p className="font-semibold text-ink">iPhone / iPad (Safari)</p>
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
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="vf-btn-primary w-full"
            >
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
}
