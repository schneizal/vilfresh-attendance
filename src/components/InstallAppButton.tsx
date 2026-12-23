"use client";

import { useEffect, useState } from "react";
import { Download, X } from "lucide-react";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function InstallAppButton() {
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
        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-green-600/30 px-2.5 py-1.5 text-xs font-medium text-green-700 transition hover:bg-green-50"
      >
        <Download className="h-3.5 w-3.5" />
        <span>Install</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="animate-vf-in w-full max-w-sm space-y-4 rounded-xl bg-white p-5 shadow-lg">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-gray-900">
                Install VilFresh App
              </h2>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1 text-gray-400 hover:text-gray-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-gray-600">
              <div>
                <p className="font-semibold text-gray-900">Android (Chrome)</p>
                <p className="mt-0.5">
                  Tap <strong>⋮ menu</strong> → <strong>Install app</strong>.
                </p>
              </div>
              <div className="border-t border-gray-100 pt-2.5">
                <p className="font-semibold text-gray-900">iPhone / iPad (Safari)</p>
                <p className="mt-0.5">
                  Tap <strong>Share</strong> → <strong>Add to Home Screen</strong>.
                </p>
              </div>
              <div className="border-t border-gray-100 pt-2.5">
                <p className="font-semibold text-gray-900">Windows / Mac</p>
                <p className="mt-0.5">
                  Click the install icon in the right side of the browser
                  address bar.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full rounded-lg bg-green-600 py-2 text-xs font-medium text-white hover:bg-green-700"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}
