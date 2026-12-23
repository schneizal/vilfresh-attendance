"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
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
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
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

  const handleRevoke = async (device: KioskDevice) => {
    if (
      !window.confirm(
        `Revoke Kiosk "${device.hub_name}"? That device will be locked out immediately.`
      )
    ) {
      return;
    }
    try {
      await revokeKioskDevice(device.id, device.hub_name);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to revoke kiosk device."
      );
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

        {devices.length === 0 ? (
          <p className="text-xs text-gray-400">No kiosk devices paired yet.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {devices.map((dev) => (
              <li
                key={dev.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div>
                  <p className="text-sm font-medium text-gray-900">
                    {dev.hub_name}{" "}
                    <span
                      className={`ml-1.5 text-xs ${
                        dev.is_active ? "text-green-700" : "text-red-600"
                      }`}
                    >
                      · {dev.is_active ? "Active" : "Revoked"}
                    </span>
                  </p>
                  <p className="text-xs text-gray-400">
                    Paired {new Date(dev.paired_at).toLocaleString()}
                  </p>
                </div>

                {dev.is_active && (
                  <button
                    type="button"
                    onClick={() => void handleRevoke(dev)}
                    className="text-xs font-medium text-red-600 hover:underline"
                  >
                    Revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
