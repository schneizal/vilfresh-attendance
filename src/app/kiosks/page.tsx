"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { PageLoader } from "@/components/PageLoader";
import { ListSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import {
  generateKioskPairingPin,
  listKioskDevices,
  listKioskPairingCodes,
  revokeKioskDevice,
} from "@/lib/authService";
import { getSupabaseClient } from "@/lib/supabase";
import { HUB_LOCATIONS } from "@/types/attendance";
import type { KioskDevice, KioskPairingCode } from "@/types/auth";

export default function KiosksManagementPage() {
  const router = useRouter();
  const { loading, profile } = useAuth();

  const [hubName, setHubName] = useState<string>(HUB_LOCATIONS[0]);
  const [exitPin, setExitPin] = useState("4321");
  const [generating, setGenerating] = useState(false);
  const [latestPin, setLatestPin] = useState<KioskPairingCode | null>(null);
  const [activeCodes, setActiveCodes] = useState<KioskPairingCode[]>([]);
  const [devices, setDevices] = useState<KioskDevice[]>([]);
  const [fetching, setFetching] = useState(true);
  const [revokeTarget, setRevokeTarget] = useState<KioskDevice | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setFetching(true);
    try {
      const [codes, devs] = await Promise.all([
        listKioskPairingCodes(),
        listKioskDevices(),
      ]);
      setActiveCodes(codes);
      setDevices(devs);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load kiosk devices."
      );
    } finally {
      setFetching(false);
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!profile) {
      router.replace("/login");
      return;
    }
    if (profile.role !== "owner" && profile.role !== "admin") {
      router.replace("/");
      return;
    }
    void loadData();
  }, [loadData, loading, profile, router]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const handleCopyPin = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => {
        setCopiedCode((prev) => (prev === code ? null : prev));
      }, 2000);
    } catch {
      setError("Could not copy PIN to clipboard.");
    }
  };

  const handleRevokePin = async (codeId: string) => {
    setError(null);
    try {
      const supabase = getSupabaseClient();
      if (!supabase) return;
      const { error: delError } = await supabase
        .from("kiosk_pairing_codes")
        .delete()
        .eq("id", codeId);
      if (delError) throw new Error(delError.message);
      if (latestPin?.id === codeId) setLatestPin(null);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to revoke pairing PIN."
      );
    }
  };
  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGenerating(true);
    setError(null);
    try {
      const created = await generateKioskPairingPin(hubName, exitPin);
      setLatestPin(created);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not generate Kiosk PIN."
      );
    } finally {
      setGenerating(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      await revokeKioskDevice(revokeTarget.id, revokeTarget.hub_name);
      setRevokeTarget(null);
      await loadData();
    } catch (err) {
      setRevokeTarget(null);
      setError(
        err instanceof Error ? err.message : "Failed to revoke kiosk device."
      );
    } finally {
      setRevoking(false);
    }
  };

  if (
    loading ||
    !profile ||
    (profile.role !== "owner" && profile.role !== "admin")
  ) {
    return <PageLoader />;
  }

  return (
    <div className="animate-vf-in space-y-6">
      <div>
        <p className="vf-eyebrow">Hub Devices</p>
        <h1 className="font-display mt-1 text-3xl font-medium tracking-tight text-ink">
          Kiosks
        </h1>
        <p className="mt-0.5 text-sm text-ink-muted">
          Pair and monitor dedicated hub face-recognition kiosks.
        </p>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-danger/25 bg-red-50/80 px-4 py-2.5 text-xs font-medium text-danger"
        >
          {error}
        </p>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={handleGenerate} className="vf-card space-y-4 p-6">
          <h2 className="font-display text-xl font-medium text-ink">
            Generate Pairing PIN
          </h2>

          <div>
            <label
              htmlFor="kiosk-hub-name"
              className="mb-1 block text-xs font-semibold text-ink-soft"
            >
              Hub Location
            </label>
            <select
              id="kiosk-hub-name"
              required
              value={hubName}
              onChange={(e) => setHubName(e.target.value)}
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
            <label
              htmlFor="kiosk-exit-pin"
              className="mb-1 block text-xs font-semibold text-ink-soft"
            >
              Exit PIN (4–8 digits)
            </label>
            <input
              id="kiosk-exit-pin"
              required
              inputMode="numeric"
              minLength={4}
              maxLength={8}
              value={exitPin}
              onChange={(e) => setExitPin(e.target.value.replace(/\D/g, ""))}
              className="vf-input"
            />
          </div>

          <button
            type="submit"
            disabled={generating}
            className="vf-btn-primary w-full"
          >
            {generating ? "Generating..." : "Generate 6-Digit PIN"}
          </button>

          {latestPin && (
            <div className="rounded-2xl bg-forest-deep p-5 text-center text-cream">
              <p className="text-xs text-cream/70">
                Pairing PIN for {latestPin.hub_name} (valid 10 mins)
              </p>
              <p className="mt-1 font-mono text-4xl font-bold tracking-[0.28em] text-gold-light">
                {latestPin.code}
              </p>
              <button
                type="button"
                onClick={() => void handleCopyPin(latestPin.code)}
                className="mt-3 inline-flex items-center gap-1.5 rounded-full border border-white/20 px-3 py-1 text-xs font-medium text-cream hover:bg-white/10"
              >
                {copiedCode === latestPin.code ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-gold-light" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy PIN
                  </>
                )}
              </button>
            </div>
          )}
        </form>

        <div className="vf-card space-y-3 p-6">
          {(() => {
            const liveCodes = activeCodes.filter(
              (c) => new Date(c.expires_at).getTime() > nowMs
            );
            return (
              <>
                <h2 className="font-display text-xl font-medium text-ink">
                  Active PINs ({liveCodes.length})
                </h2>
                {liveCodes.length === 0 ? (
                  <p className="py-4 text-xs text-ink-muted">No active PINs.</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {liveCodes.map((c) => {
                      const minsLeft = Math.max(
                        1,
                        Math.ceil(
                          (new Date(c.expires_at).getTime() - nowMs) / 60000
                        )
                      );
                      return (
                        <li
                          key={c.id}
                          className="flex items-center justify-between gap-2 py-3"
                        >
                          <div>
                            <p className="text-sm font-semibold text-ink">
                              {c.hub_name}
                            </p>
                            <p className="text-xs text-ink-muted">
                              Expires in {minsLeft}m (
                              {new Date(c.expires_at).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                              )
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-lg font-bold tracking-widest text-forest">
                              {c.code}
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopyPin(c.code)}
                              className="p-1.5 text-ink-muted hover:text-forest"
                              title="Copy PIN"
                            >
                              {copiedCode === c.code ? (
                                <Check className="h-3.5 w-3.5 text-forest" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRevokePin(c.id)}
                              className="p-1.5 text-ink-muted hover:text-danger"
                              title="Revoke PIN"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* Paired Devices */}
      <div className="vf-card space-y-3 p-6">
        <h2 className="font-display text-xl font-medium text-ink">
          Paired Devices ({devices.length})
        </h2>

        {fetching ? (
          <ListSkeleton rows={2} />
        ) : devices.length === 0 ? (
          <p className="text-xs text-ink-muted">No kiosk devices paired yet.</p>
        ) : (
          <ul className="divide-y divide-line">
            {devices.map((dev) => {
              const lastSeenMs = dev.last_seen_at
                ? new Date(dev.last_seen_at).getTime()
                : 0;
              const isOnline =
                dev.is_active &&
                lastSeenMs > 0 &&
                Date.now() - lastSeenMs <= 5 * 60 * 1000;

              return (
                <li
                  key={dev.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-semibold text-ink">
                        {dev.hub_name}
                      </p>
                      {!dev.is_active ? (
                        <span className="text-xs font-medium text-danger">· Revoked</span>
                      ) : isOnline ? (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-forest">
                          <span className="h-2 w-2 rounded-full bg-forest" />
                          Online
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
                          <span className="h-2 w-2 rounded-full bg-ink-muted/40" />
                          Offline
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-ink-muted">
                      Paired {new Date(dev.paired_at).toLocaleString()}
                      {dev.last_seen_at
                        ? ` · Last seen ${new Date(dev.last_seen_at).toLocaleString()}`
                        : ""}
                    </p>
                  </div>

                  {dev.is_active && (
                    <button
                      type="button"
                      onClick={() => setRevokeTarget(dev)}
                      className="text-xs font-semibold text-danger hover:underline"
                    >
                      Revoke
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke Kiosk Device?"
        description={
          revokeTarget
            ? `Revoke "${revokeTarget.hub_name}"? That device will be locked out of Kiosk Mode immediately.`
            : ""
        }
        confirmLabel="Revoke Device"
        variant="danger"
        busy={revoking}
        onConfirm={() => void handleConfirmRevoke()}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}
