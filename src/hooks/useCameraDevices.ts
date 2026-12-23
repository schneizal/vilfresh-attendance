"use client";

import { useCallback, useEffect, useState } from "react";

const PREFERRED_CAM_KEY = "vilfresh_preferred_camera_id";

export interface CameraDeviceOption {
  deviceId: string;
  label: string;
}

export function useCameraDevices() {
  const [devices, setDevices] = useState<CameraDeviceOption[]>([]);
  const [selectedDeviceId, setSelectedDeviceIdState] = useState<string>("");

  const refreshDevices = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      !navigator.mediaDevices.enumerateDevices
    ) {
      return;
    }

    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = all
        .filter((d) => d.kind === "videoinput")
        .map((d, index) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${index + 1}`,
        }));

      setDevices(videoInputs);

      const saved =
        typeof window !== "undefined"
          ? window.localStorage.getItem(PREFERRED_CAM_KEY) ?? ""
          : "";

      setSelectedDeviceIdState((current) => {
        if (current && videoInputs.some((d) => d.deviceId === current)) {
          return current;
        }
        if (saved && videoInputs.some((d) => d.deviceId === saved)) {
          return saved;
        }
        return videoInputs[0]?.deviceId ?? "";
      });
    } catch {
      // Ignore enumeration errors before permission is granted
    }
  }, []);

  const setSelectedDeviceId = useCallback((deviceId: string) => {
    setSelectedDeviceIdState(deviceId);
    if (typeof window !== "undefined") {
      if (deviceId) {
        window.localStorage.setItem(PREFERRED_CAM_KEY, deviceId);
      } else {
        window.localStorage.removeItem(PREFERRED_CAM_KEY);
      }
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener("devicechange", refreshDevices);
      return () => {
        navigator.mediaDevices.removeEventListener(
          "devicechange",
          refreshDevices
        );
      };
    }
  }, [refreshDevices]);

  return {
    devices,
    selectedDeviceId,
    setSelectedDeviceId,
    refreshDevices,
  };
}
