import type { DeviceMonitorSummary, Monitor, MonitorHistoryPoint } from "../api/client";
import type { Incident } from "../types";

export const BEAT_COLOR: Record<string, string> = {
  online:  "#2dba7c",
  offline: "#e05050",
  healthy: "#2dba7c",
  unhealthy: "#e05050",
  unknown: "#7a8fa0",
};

export const HB_MAX_BEATS = 60;

export const MON_COL_WIDTHS_KEY = "netmap.mon_col_widths_v10";
// Device | IP | Type | Status | Heartbeat | 24 h | 7 d | Latency | Services | Checked
export const MON_DEFAULT_COL_WIDTHS = [180, 126, 130, 172, 208, 68, 68, 82, 116, 88];
export const MON_COL_COUNT = MON_DEFAULT_COL_WIDTHS.length;
export const MON_FAVOURITE_COL_WIDTH = 44;
export const MON_MIN_COL_WIDTH = 50;

export const MON_DEVICES_PAGE_SIZE_KEY = "netmap.mon_devices_page_size";
export const MONITORS_PAGE_SIZE_KEY = "netmap.monitors_page_size";
export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

export function loadPageSize(key: string, fallback = 100): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  } catch {
    return fallback;
  }
}

export function beatBg(status: string) {
  return BEAT_COLOR[status] ?? BEAT_COLOR.unknown;
}

export function sampleHistory(full: MonitorHistoryPoint[]): MonitorHistoryPoint[] {
  if (full.length <= HB_MAX_BEATS) return full;
  return Array.from({ length: HB_MAX_BEATS }, (_, i) =>
    full[Math.round(i * (full.length - 1) / (HB_MAX_BEATS - 1))],
  );
}

export function computeIncidents(history: MonitorHistoryPoint[]): Incident[] {
  const incidents: Incident[] = [];
  let incidentStart: string | null = null;
  for (const h of history) {
    const isDown = h.is_healthy === false || (h.is_healthy === null && h.status === "offline");
    if (isDown && incidentStart === null) {
      incidentStart = h.checked_at;
    } else if (!isDown && incidentStart !== null) {
      const durationMin = Math.round((new Date(h.checked_at).getTime() - new Date(incidentStart).getTime()) / 60_000);
      incidents.push({ start: incidentStart, end: h.checked_at, durationMin });
      incidentStart = null;
    }
  }
  if (incidentStart !== null) incidents.push({ start: incidentStart, end: null, durationMin: null });
  return incidents.reverse();
}

export function loadMonColWidths(): number[] | null {
  try {
    const raw = window.localStorage.getItem(MON_COL_WIDTHS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.length === MON_COL_COUNT && parsed.every((v) => typeof v === "number" && v >= 40)) {
      return parsed as number[];
    }
  } catch { /* ignore */ }
  return null;
}

export function fmtMonitorRtt(ms: number | null): string {
  return ms !== null ? `${ms.toFixed(0)} ms` : "—";
}

export function fmtMonitorUptime(pct: number | null): string {
  return pct !== null ? `${pct.toFixed(1)}%` : "—";
}

export function fmtMonitorWhen(iso: string | null): string {
  if (!iso) return "Never";
  return new Date(iso).toLocaleString();
}

export type MonitorState = { tone: "online" | "offline" | "paused" | "unknown"; label: string };

/** Status pill wording, matching Inventory's (utils/deviceHealth.ts). */
export function deviceMonitorState(device: Pick<DeviceMonitorSummary, "health_status" | "expected_status" | "status">): MonitorState {
  if (device.health_status === "healthy") return { tone: "online", label: device.expected_status === "offline" ? "expected offline" : "online" };
  if (device.health_status === "unhealthy") return { tone: "offline", label: device.status };
  return { tone: device.health_status, label: device.health_status };
}

export function endpointMonitorState(monitor: Pick<Monitor, "enabled" | "last_status">): MonitorState {
  if (!monitor.enabled) return { tone: "paused", label: "paused" };
  const tone = monitor.last_status === "online" || monitor.last_status === "offline" ? monitor.last_status : "unknown";
  return { tone, label: tone };
}
