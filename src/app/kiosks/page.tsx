"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ListSkeleton } from "@/components/Skeleton";
import { useAuth } from "@/context/AuthContext";
import {
  generateKioskPairingPin,
  listKioskDevices,
  listKioskPairingCodes,
  revokeKioskDevice,
} from "@/lib/authService";
import type { KioskDevice, KioskPairingCode } from "@/types/auth";

export default function KiosksManagementPage() {
  const router = useRouter();
  const { loading, profile } = useAuth();

  const [hubName, setHubName] = useState("Coimbatore Central Gate");
  const [exitPin, setExitPin] = useState("4321");
  const [generating, setGenerating] = useState(false);
  const [latestPin, setLatestPin] = useState<KioskPairingCode | null>(null);
  const [activeCodes, setActiveCodes] = useState<KioskPairingCode[]>([]);
  const [devices, setDevices] = useState<KioskDevice[]>([]);
  const [fetching, setFetching] = useState(true);
  const [revokeTarget, setRevokeTarget] = useState<KioskDevice | null>(null);
  const [revoking, setRevoking] = useState(false);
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
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-green-600" />
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-bold text-gray-900">Kiosk Devices</h1>
        <p className="text-sm text-gray-500">
          Generate a 6-digit PIN to pair a hub device into locked Kiosk Mode.
        </p>
      </div>

      {error && (
        <p className="border-l-2 border-red-600 pl-3 text-xs text-red-700">
          {error}
        </p>
      )}

      <div className="grid gap-10 lg:grid-cols-2">
        <form onSubmit={handleGenerate} className="space-y-4">
          <h2 className="text-sm font-semibold text-gray-900">
            Generate Pairing PIN
          </h2>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              Hub / Gate Name
            </label>
            <input
              required
              value={hubName}
              onChange={(e) => setHubName(e.target.value)}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-gray-700">
              Admin Exit PIN (to unlock Kiosk Mode)
            </label>
            <input
              required
              inputMode="numeric"
              minLength={4}
              maxLength={8}
              value={exitPin}
              onChange={(e) => setExitPin(e.target.value.replace(/\D/g, ""))}
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={generating}
            className="w-full rounded-lg bg-green-600 py-2.5 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
          >
            {generating ? "Generating..." : "Generate 6-Digit PIN"}
          </button>

          {latestPin && (
            <div className="border-t border-gray-200 pt-4 text-center">
              <p className="text-xs text-gray-500">
                Pairing PIN for {latestPin.hub_name} (valid 10 mins)
              </p>
              <p className="mt-1 font-mono text-4xl font-bold tracking-[0.28em] text-green-700">
                {latestPin.code}
              </p>
            </div>
          )}
        </form>

        <div className="space-y-3 border-t border-gray-200 pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
          <h2 className="text-sm font-semibold text-gray-900">
            Active Unused PINs ({activeCodes.length})
          </h2>
          {activeCodes.length === 0 ? (
            <p className="py-4 text-xs text-gray-400">No active PINs.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {activeCodes.map((c) => (
                <li
                  key={c.id}
                  className="flex items-center justify-between py-3"
                >
                  <div>
                    <p className="text-sm font-medium text-gray-900">
                      {c.hub_name}
                    </p>
                    <p className="text-xs text-gray-400">
                      Expires{" "}
                      {new Date(c.expires_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </p>
                  </div>
                  <span className="font-mono text-lg font-bold tracking-widest text-green-700">
                    {c.code}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Paired Devices */}
      <div className="space-y-3 border-t border-gray-200 pt-6">
        <h2 className="text-sm font-semibold text-gray-900">
          Paired Kiosk Devices ({devices.length})
        </h2>

        {fetching ? (
          <ListSkeleton rows={2} />
        ) : devices.length === 0 ? (
          <p className="text-xs text-gray-400">No kiosk devices paired yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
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
                      <p className="text-sm font-medium text-gray-900">
                        {dev.hub_name}
                      </p>
                      {!dev.is_active ? (
                        <span className="text-xs text-red-600">· Revoked</span>
                      ) : isOnline ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700">
                          <span className="h-2 w-2 rounded-full bg-green-600" />
                          Online
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-gray-500">
                          <span className="h-2 w-2 rounded-full bg-gray-300" />
                          Offline
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-gray-400">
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
                      className="text-xs font-medium text-red-600 hover:underline"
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
