import { useEffect, useState } from "react";
import { api, type AlertSnooze } from "../../api/client";
import { useToast } from "../../components/Toast";

/** One device's alert snooze. It is read again when `health` changes, because recovery can end it. */
export function useDeviceSnooze(accessToken: string, deviceId: number, health: string) {
  const [snooze, setSnooze] = useState<AlertSnooze | null>(null);
  const toast = useToast();
  useEffect(() => {
    let stale = false;
    api.getDeviceSnooze(accessToken, deviceId).then((value) => { if (!stale) setSnooze(value); }).catch(() => { if (!stale) setSnooze(null); });
    return () => { stale = true; };
  }, [accessToken, deviceId, health]);
  const change = async (request: () => Promise<AlertSnooze | null>) => {
    try {
      setSnooze(await request());
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not change the snooze");
    }
  };
  return {
    snooze,
    onSnooze: (until: string | null) => change(() => api.snoozeDevice(accessToken, deviceId, until)),
    onEnd: () => change(() => api.endDeviceSnooze(accessToken, deviceId).then(() => null)),
  };
}
