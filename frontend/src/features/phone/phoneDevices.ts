import type { Device, DeviceMonitorSummary } from "../../api/client";
import { deviceLabel } from "../../utils/format";
import type { DeviceHealth } from "../../utils/deviceHealth";

export function downFor(since: string | null | undefined, now = Date.now()): string {
  if (!since) return "Down";
  const minutes = Math.max(1, Math.floor((now - Date.parse(since)) / 60_000));
  const hours = Math.floor(minutes / 60);
  const parts = minutes < 60
    ? [[minutes, "min"]]
    : hours < 24 ? [[hours, "h"], [minutes % 60, "min"]] : [[Math.floor(hours / 24), "d"], [hours % 24, "h"]];
  return `Down ${parts.filter(([count]) => count).map((part) => part.join(" ")).join(" ")}`;
}

export function phoneDeviceValue(device: Device, health: DeviceHealth, summary: DeviceMonitorSummary | undefined): string {
  const expectedOffline = device.expected_status === "offline";
  if (health === "offline") return expectedOffline ? "Should be offline" : downFor(summary?.down_since);
  if (health === "online") {
    if (expectedOffline) return "Expected offline";
    return summary?.avg_rtt_24h != null ? `${summary.avg_rtt_24h.toFixed(1)} ms` : "Online";
  }
  return { warning: "Warning", unknown: "Not checked", paused: "Paused", disabled: "Disabled" }[health];
}

export function comparePhoneDevices(healthFor: (device: Device) => DeviceHealth) {
  return (a: Device, b: Device) =>
    Number(healthFor(b) === "offline") - Number(healthFor(a) === "offline")
    || deviceLabel(a).localeCompare(deviceLabel(b), undefined, { numeric: true, sensitivity: "base" });
}

export function phoneDeviceState(device: Device, health: DeviceHealth, summary: DeviceMonitorSummary | undefined): string {
  if (health === "online" && device.expected_status !== "offline") return "Online";
  return phoneDeviceValue(device, health, summary).replace(/^Down (?=\d)/, "Down for ");
}
