import type { MonitorTargetInfo } from "../api/client";
import { timeAgo } from "./history";

/** The hostname NetMap checks, or null when it checks the saved IP address. */
export function monitoredHostname(device: MonitorTargetInfo): string | null {
  return device.monitor_target === "hostname" ? device.monitor_hostname ?? null : null;
}

/** Display name, falling back to whatever else identifies the device. */
export function monitoredDeviceName(device: MonitorTargetInfo & { display_name: string | null; hostname: string | null; ip_address: string }): string {
  return device.display_name || device.hostname || device.ip_address || monitoredHostname(device) || "Unnamed device";
}

export function lookupAge(iso: string) {
  const age = timeAgo(iso);
  return age === "Just now" ? "just now" : `${age} ago`;
}

export function lastFoundText(device: MonitorTargetInfo): string | null {
  if (!device.monitor_resolved_ip || !device.monitor_resolved_at) return null;
  return `${device.monitor_resolved_ip}, ${lookupAge(device.monitor_resolved_at)}`;
}
