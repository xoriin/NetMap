import { useEndpointMonitors } from "../../hooks/useEndpointMonitors";
import { useState, useEffect, useMemo, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./overview.css";
import { Plug, Plus, Search, Star, Timer } from "lucide-react";
import {
  IconServer, IconWifi, IconWifiOff, IconMap, IconBolt,
  IconGauge, IconArrowRight, IconChartBar, IconDeviceDesktop, IconShieldCheck,
} from "@tabler/icons-react";
import {
  api,
  type AlertEvent,
  type DeviceAnalysis,
  type FleetSummary,
  type Device,
  type DeviceMonitorSummary,
  type DevicePayload,
  type DashboardSummary,
  type MonitorHistoryPoint,
  type MonitorCheckHistoryPoint,
  type TopologyGraph,
  type TopologyGroup,
  type Site,
  type SnmpProfile,
  type User,
} from "../../api/client";
import { type AppRoute } from "../../routes";
import { PanelSkeleton } from "../../components/Skeleton";
import { formatDeviceTypeLabel, deviceLabel } from "../../utils/format";
import { deviceHealth, deviceHealthLabel } from "../../utils/deviceHealth";
import { DashStat } from "../../components/DashStat";
import { BarList, ColumnChart, DonutChart, CountUp, type ChartColor } from "../../components/Charts";
import { MovableChartPair } from "../../components/MovableChartPair";
import { InsightPanel } from "../../components/InsightPanel";
import { SpaLink } from "../../components/SpaLink";
import { useConfirm } from "../../components/ConfirmDialog";
import { ObservationsAlert } from "../../components/ObservationsAlert";
import { AnomalyBadge, MonStatusDot, RttSparkline, TrendBadge, UptimeBadge } from "../../components/MonitorBadges";
import { HeartbeatBar, HeartbeatTimeline } from "../../components/HeartbeatBar";
import { DeviceForm } from "../devices/DeviceForm";
import { createDeviceWithReservationConfirmation } from "../devices/createDevice";
import { DiscoveryModal } from "../topology/DiscoveryModal";
import { computeIncidents } from "../../utils/monitoring";
import { readJson, writeJson } from "../../utils/storage";
import { useApiQuery, useApiMutation } from "../../hooks/useApiQuery";
import { useDeviceTypes } from "../../hooks/useDeviceTypes";
import { resolveEntityColor } from "../../utils/entityColor";
import { navigateToMonitoringView } from "../monitoring/monitoringNavigation";
import { MonitorDetails } from "../monitoring/MonitorDetails";

type OverviewFavouriteSnapshot = {
  updatedAt: string;
  devices: DeviceMonitorSummary[];
};

function OverviewPanelIdentity({ icon, title, meta }: { icon: ReactNode; title: string; meta?: ReactNode }) {
  return (
    <span className="overview-panel-identity">
      <span className="overview-panel-icon" aria-hidden="true">{icon}</span>
      <span className="overview-panel-title">{title}</span>
      {meta !== undefined && <span className="overview-panel-meta">{meta}</span>}
    </span>
  );
}

function readFavouriteSnapshot(key: string): DeviceMonitorSummary[] {
  const snapshot = readJson<OverviewFavouriteSnapshot>(key);
  return Array.isArray(snapshot?.devices) ? snapshot.devices : [];
}

/**
 * Overview has no `dash-status-dot--disabled` / `nm-status--disabled` rule, and
 * disabled devices are excluded from the counts anyway, so they fold into
 * "unknown" here. Everything else defers to the shared health model.
 */
function overviewDeviceHealth(device: Device): "online" | "offline" | "warning" | "unknown" | "paused" {
  const health = deviceHealth(device);
  return health === "disabled" ? "unknown" : health;
}

function overviewDeviceHealthLabel(device: Device): string {
  if (device.status === "disabled") return "unknown";
  return deviceHealthLabel(device);
}

const HEALTH_ITEMS: { key: "online" | "offline" | "warning" | "paused" | "unknown"; label: string; color: ChartColor }[] = [
  { key: "online", label: "Online", color: "--dash-green" },
  { key: "offline", label: "Offline", color: "--dash-red" },
  { key: "warning", label: "Warning", color: "--dash-amber" },
  { key: "paused", label: "Paused", color: "--dash-paused" },
  { key: "unknown", label: "Unknown", color: "--dash-muted" },
];

export function OverviewWorkspace({
  accessToken,
  canWrite,
  canManageDiscovery,
  favouriteIds,
  graph,
  onDeviceChange,
  onGraphChange,
  onNavigate,
  onObservationActioned,
  onToggleFavourite,
  openObservationCount,
  summary,
  user,
}: {
  accessToken: string | null;
  canWrite: boolean;
  canManageDiscovery: boolean;
  favouriteIds: Set<number>;
  graph: TopologyGraph;
  onDeviceChange: (device: Device) => void;
  onGraphChange: () => Promise<void>;
  onNavigate: (route: AppRoute) => void;
  onObservationActioned?: () => void;
  onToggleFavourite: (deviceId: number) => void;
  openObservationCount?: number;
  summary: DashboardSummary | null;
  user: User;
}) {
  const confirmAction = useConfirm();
  const deviceTypesQuery = useDeviceTypes(accessToken);
  const deviceTypeOptions = deviceTypesQuery.options;
  const monQuery = useApiQuery(
    accessToken
      ? async () => {
          const [fleet, devices] = await Promise.all([
            api.getMonitoringSummary(accessToken),
            api.listMonitoringDevices(accessToken),
          ]);
          return { fleet, devices };
        }
      : null,
    [accessToken],
    { rememberAs: "overview.monitoring" },
  );
  const monFleet = monQuery.data?.fleet ?? null;
  const monDevices = useMemo(() => monQuery.data?.devices ?? [], [monQuery.data]);
  const monLoading = monQuery.isLoading;
  const favouriteSnapshotKey = `netmap.overview.favourites.${user.id}`;

  const groupsQuery = useApiQuery(
    accessToken ? () => api.topologyGroups(accessToken) : null,
    [accessToken],
    { rememberAs: "topology.groups" },
  );
  const formOptionsQuery = useApiQuery(
    accessToken && canWrite
      ? async () => {
          const [sites, snmpProfiles] = await Promise.all([
            api.sites(accessToken),
            api.listSnmpProfiles(accessToken),
          ]);
          return { sites, snmpProfiles };
        }
      : null,
    [accessToken, canWrite],
  );
  const groups = groupsQuery.data ?? [];
  const sites = formOptionsQuery.data?.sites ?? [];
  const snmpProfiles = formOptionsQuery.data?.snmpProfiles ?? [];

  const [alertDismissed, setAlertDismissed] = useState(false);
  const [favouriteSearch, setFavouriteSearch] = useState("");
  const [showDeviceForm, setShowDeviceForm] = useState(false);
  const [showScanModal, setShowScanModal] = useState(false);
  const [selectedFavouriteId, setSelectedFavouriteId] = useState<number | null>(null);
  const [favouriteHistory, setFavouriteHistory] = useState<MonitorHistoryPoint[]>([]);
  const [favouriteHistoryHours, setFavouriteHistoryHours] = useState(24);
  const [favouriteHistoryLoading, setFavouriteHistoryLoading] = useState(false);
  const [favouriteAnalysis, setFavouriteAnalysis] = useState<DeviceAnalysis | null>(null);
  const [favouriteAlertEvents, setFavouriteAlertEvents] = useState<AlertEvent[]>([]);
  const [cachedFavouriteDevices, setCachedFavouriteDevices] = useState<DeviceMonitorSummary[]>(
    () => readFavouriteSnapshot(favouriteSnapshotKey),
  );

  // Favourited standalone endpoints (GitHub #31). Kept as its own query rather
  // than folded into monDevices: endpoints are not inventory devices and must
  // never affect the device counts above.
  const monitorsQuery = useEndpointMonitors(accessToken);
  const offlineEndpoints = (monitorsQuery.data ?? []).filter((monitor) => monitor.enabled && monitor.last_status === "offline");
  const [selectedMonitorId, setSelectedMonitorId] = useState<number | null>(null);
  const [monitorHistory, setMonitorHistory] = useState<MonitorCheckHistoryPoint[]>([]);
  const [monitorHistoryLoading, setMonitorHistoryLoading] = useState(false);
  const selectedMonitor = (monitorsQuery.data ?? []).find((monitor) => monitor.id === selectedMonitorId) ?? null;
  useEffect(() => {
    setMonitorHistory([]);
    if (selectedMonitorId === null || !accessToken) return;
    setMonitorHistoryLoading(true);
    let cancelled = false;
    void api.getMonitorHistory(accessToken, selectedMonitorId, 24)
      .then((points) => { if (!cancelled) setMonitorHistory(points); })
      .catch(() => { if (!cancelled) setMonitorHistory([]); })
      .finally(() => { if (!cancelled) setMonitorHistoryLoading(false); });
    // Keep the open popup live: refresh its history silently while it's open.
    const id = window.setInterval(() => {
      void api.getMonitorHistory(accessToken, selectedMonitorId, 24)
        .then((points) => { if (!cancelled) setMonitorHistory(points); })
        .catch(() => undefined);
    }, 15_000);
    return () => { cancelled = true; window.clearInterval(id); };
  }, [accessToken, selectedMonitorId]);
  const favouriteMonitors = useMemo(
    () => (monitorsQuery.data ?? []).filter((monitor) => monitor.is_favourite),
    [monitorsQuery.data],
  );
  async function unfavouriteMonitor(monitorId: number) {
    if (!accessToken) return;
    try {
      await api.toggleMonitorFavourite(accessToken, monitorId);
    } finally {
      // Refetch either way — on failure this restores the true server state.
      void monitorsQuery.reload({ silent: true });
    }
  }

  function openStatusInMonitoring(label: string) {
    const item = HEALTH_ITEMS.find((entry) => entry.label === label);
    if (!item) return;
    onNavigate("/monitoring");
    window.history.replaceState(null, "", `/monitoring?status=${item.key}`);
    navigateToMonitoringView("devices", true);
  }

  function openEndpointMonitoring() {
    onNavigate("/monitoring");
    // onNavigate updates the pathname synchronously; select the nested view
    // afterwards so Monitoring mounts directly on its Endpoints tab.
    navigateToMonitoringView("endpoints", true);
  }

  const visibleFavouriteMonitors = useMemo(() => {
    const q = favouriteSearch.trim().toLowerCase();
    if (!q) return favouriteMonitors;
    return favouriteMonitors.filter((monitor) =>
      monitor.name.toLowerCase().includes(q) || monitor.url.toLowerCase().includes(q));
  }, [favouriteMonitors, favouriteSearch]);

  const createDevice = useApiMutation(
    (payload: DevicePayload) => createDeviceWithReservationConfirmation(accessToken!, payload, confirmAction),
    { successMessage: "Device created", errorToast: false },
  );
  const busy = createDevice.isBusy;
  const actionError = createDevice.error;

  async function submitNewDevice(payload: DevicePayload) {
    if (!accessToken) return;
    const created = await createDevice.run(payload);
    if (created === null) return;
    onDeviceChange(created);
    setShowDeviceForm(false);
  }

  const statusCounts = useMemo(() => {
    const c = { online: 0, offline: 0, warning: 0, unknown: 0, paused: 0 };
    for (const d of graph.devices) {
      if (d.status === "disabled") continue;
      const status = overviewDeviceHealth(d);
      if (status === "online") c.online++;
      else if (status === "offline") c.offline++;
      else if (status === "warning") c.warning++;
      else if (status === "paused") c.paused++;
      else c.unknown++;
    }
    return c;
  }, [graph.devices]);

  const total = graph.devices.filter((device) => device.status !== "disabled").length;

  const groupCount = useMemo(
    () => new Set(graph.devices.map((d) => d.topology_group).filter(Boolean)).size,
    [graph.devices],
  );

  const recentDevices = useMemo(
    () => [...graph.devices].sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()).slice(0, 8),
    [graph.devices],
  );

  const offlineDevices = useMemo(
    () => graph.devices.filter((d) => overviewDeviceHealth(d) === "offline"),
    [graph.devices],
  );

  const outageKey = [...offlineDevices.map((d) => `device:${d.id}`), ...offlineEndpoints.map((m) => `endpoint:${m.id}`)].sort().join(",");
  const outageCount = offlineDevices.length + offlineEndpoints.length;
  useEffect(() => { setAlertDismissed(false); }, [outageKey]);

  const typeBreakdown = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of graph.devices) {
      const k = d.device_type || "Unknown";
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [graph.devices]);

  const vendorBreakdown = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of graph.devices) {
      if (d.vendor) m.set(d.vendor, (m.get(d.vendor) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [graph.devices]);

  const deviceTypeColors = useMemo(() => new Map(
    deviceTypeOptions.map((option) => [option.value, resolveEntityColor(option.color, option.value)]),
  ), [deviceTypeOptions]);

  const groupColors = useMemo(() => {
    const colors = new Map<string, string>();
    for (const group of groups) {
      const color = resolveEntityColor(group.color, group.name);
      colors.set(group.name, color);
      if (group.display_name) colors.set(group.display_name, color);
    }
    return colors;
  }, [groups]);

  const groupBreakdown = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of graph.devices) {
      if (d.topology_group) m.set(d.topology_group, (m.get(d.topology_group) ?? 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  }, [graph.devices]);

  const siteCount = useMemo(() => new Set(graph.devices.map((d) => d.site_id).filter(Boolean)).size, [graph.devices]);
  const deviceName = (d: DeviceMonitorSummary) => d.display_name || d.hostname || d.ip_address;
  const slowestDevices = useMemo(
    () => monDevices.filter((d) => d.avg_rtt_24h !== null).sort((a, b) => (b.avg_rtt_24h ?? 0) - (a.avg_rtt_24h ?? 0)).slice(0, 5),
    [monDevices],
  );
  const endpointMonitors = monitorsQuery.data ?? [];

  function showOutages() {
    setAlertDismissed(false);
    const target = document.getElementById("overview-outages");
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
    target?.focus({ preventScroll: true });
  }

  // Reachability is measured against actively monitored devices — paused
  // devices are not probed, so they neither help nor hurt the percentage.
  const monitorableTotal = total - statusCounts.paused;
  const healthyPct = monitorableTotal > 0 ? Math.round((statusCounts.online / monitorableTotal) * 100) : 0;

  useEffect(() => {
    setCachedFavouriteDevices(readFavouriteSnapshot(favouriteSnapshotKey));
  }, [favouriteSnapshotKey]);

  useEffect(() => {
    if (monDevices.length === 0) return;
    const nextFavouriteDevices = monDevices.filter((d) => favouriteIds.has(d.device_id));
    setCachedFavouriteDevices(nextFavouriteDevices);
    writeJson(favouriteSnapshotKey, {
      updatedAt: new Date().toISOString(),
      devices: nextFavouriteDevices,
    } satisfies OverviewFavouriteSnapshot);
  }, [favouriteIds, favouriteSnapshotKey, monDevices]);

  const favouriteSourceDevices = monDevices.length > 0 ? monDevices : cachedFavouriteDevices;

  const favouriteDevices = useMemo(
    () => favouriteSourceDevices.filter((d) => favouriteIds.has(d.device_id)),
    [favouriteSourceDevices, favouriteIds],
  );

  const visibleFavouriteDevices = useMemo(() => {
    const q = favouriteSearch.trim().toLowerCase();
    if (!q) return favouriteDevices;
    return favouriteDevices.filter((d) => [
      d.display_name,
      d.hostname,
      d.ip_address,
      d.status,
    ].some((value) => (value ?? "").toLowerCase().includes(q)));
  }, [favouriteDevices, favouriteSearch]);

  const selectedFavouriteDevice = useMemo(
    () => favouriteSourceDevices.find((d) => d.device_id === selectedFavouriteId) ?? null,
    [favouriteSourceDevices, selectedFavouriteId],
  );

  useEffect(() => {
    if (!accessToken || selectedFavouriteId === null) {
      setFavouriteHistory([]);
      setFavouriteAnalysis(null);
      setFavouriteAlertEvents([]);
      return;
    }
    let cancelled = false;
    setFavouriteHistoryLoading(true);
    void Promise.all([
      api.getDeviceHistory(accessToken, selectedFavouriteId, favouriteHistoryHours).catch(() => []),
      api.listAlertEvents(accessToken, selectedFavouriteId).catch(() => []),
      api.getDeviceAnalysis(accessToken, selectedFavouriteId).catch((): DeviceAnalysis => ({
        device_id: selectedFavouriteId,
        baseline_rtt_ms: null, rtt_stddev: null, rtt_p50: null, rtt_p95: null,
        current_rtt_ms: null, anomaly_score: null,
        anomaly_level: "insufficient_data",
        trend: "insufficient_data", trend_pct: null,
        flap_count_24h: 0, longest_outage_minutes: null,
      })),
    ]).then(([history, events, analysis]) => {
      if (cancelled) return;
      setFavouriteHistory(history);
      setFavouriteAlertEvents(events);
      setFavouriteAnalysis(analysis);
    }).finally(() => {
      if (!cancelled) setFavouriteHistoryLoading(false);
    });
    return () => { cancelled = true; };
  }, [accessToken, selectedFavouriteId, favouriteHistoryHours]);

  function fmtTime(iso: string | null) {
    if (!iso) return "-";
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDateTime(iso: string) {
    const d = new Date(iso);
    return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " +
      d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function fmtDuration(minutes: number) {
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h} h ${m} min` : `${h} h`;
  }

  function fmtRtt(ms: number | null) {
    return ms !== null ? `${ms.toFixed(1)} ms` : "-";
  }

  return (
    <section className="dash-layout overview-workspace nm-motion">
      <div className="nm-bento">
        <InsightPanel hero title="Network Health" icon={<IconGauge size={16} />} className="nm-motion-item"
          actions={<span className="dash-panel-meta">{`${total} device${total !== 1 ? "s" : ""}`}{monFleet?.last_checked ? ` · last poll ${fmtTime(monFleet.last_checked)}` : ""}</span>}>
          {total === 0 ? (
            <div className="dash-empty-state">
              <div className="dash-empty-icon"><IconServer size={22} /></div>
              <div className="dash-empty-title">No devices yet</div>
              <div className="dash-empty-desc">Add devices from the Inventory tab to see health here.</div>
              <SpaLink href="/inventory" className="nm-btn nm-btn--sm nm-btn--secondary" onNavigate={() => onNavigate("/inventory")}>Go to Inventory</SpaLink>
            </div>
          ) : (
            <MovableChartPair id="overview.health-layout" className="overview-health-combo" names={["Health ring", "Health breakdown"]}>
              <DonutChart viewId="overview.health-ring" viewNoun="devices" label="Devices by health" legend={false} breakdownBars={false}
                centre={<CountUp value={healthyPct} suffix="%" />} sub="healthy"
                items={HEALTH_ITEMS.map(item => ({ label: item.label, value: statusCounts[item.key], color: item.color }))} />
              <ColumnChart viewId="overview.health-status" viewKind="parts" label="Devices per health status"
                height={176} barMax={56} valueLabels scale="sqrt" onSelect={openStatusInMonitoring}
                series={[{ key: "devices", label: "Devices", color: "--dash-green" }]}
                rows={HEALTH_ITEMS.filter(item => statusCounts[item.key] > 0).map(item => ({ label: item.label, devices: statusCounts[item.key], color: item.color }))} />
            </MovableChartPair>
          )}
        </InsightPanel>
        <div className="dash-stats nm-bento-stats nm-summary-band">
          <DashStat className="nm-motion-item" label="Total devices" value={<CountUp value={total} />} sub={`${monDevices.length} monitored · ${siteCount} site${siteCount === 1 ? "" : "s"}`}
            icon={<IconServer size={20} />} accent="teal" href="/inventory" onClick={() => onNavigate("/inventory")} />
          <DashStat className="nm-motion-item" label="Online" value={<CountUp value={statusCounts.online} />} sub={`${healthyPct}% of the fleet`}
            icon={<IconWifi size={20} />} accent="green" href="/monitoring" onClick={() => onNavigate("/monitoring")} />
          <DashStat className="nm-motion-item" label="Offline" value={<CountUp value={statusCounts.offline} />}
            sub={offlineDevices.length ? offlineDevices.slice(0, 3).map((d) => d.display_name || d.hostname || d.ip_address).join(", ") : "Nothing offline"}
            icon={<IconWifiOff size={20} />} accent={statusCounts.offline > 0 ? "red" : "green"} onClick={outageCount > 0 ? showOutages : undefined} />
          <DashStat className="nm-motion-item" label="Groups / VLANs" value={<CountUp value={groupCount} />} sub={groupBreakdown[0] ? `${groupBreakdown[0][0]} is the largest` : "No groups yet"}
            icon={<IconMap size={20} />} accent="purple" href="/vlans" onClick={() => onNavigate("/vlans")} />
          <DashStat className="nm-motion-item" label="Links" value={<CountUp value={graph.relationships.length} />} sub={graph.relationships.length ? "Mapped in topology" : "No links mapped yet"}
            icon={<IconBolt size={20} />} accent="blue" href="/topology" onClick={() => onNavigate("/topology")} />
          <DashStat className="nm-motion-item" label="Avg RTT" value={fmtRtt(monFleet?.avg_rtt_ms ?? null)}
            sub={slowestDevices[0] ? `Slowest: ${deviceName(slowestDevices[0])} ${fmtRtt(slowestDevices[0].avg_rtt_24h)}` : "Last 24 h"}
            icon={<IconGauge size={20} />} accent="indigo" href="/monitoring" onClick={() => onNavigate("/monitoring")} />
        </div>
      </div>

      {monitorsQuery.error && <div className="nm-alert nm-alert--error" role="alert">Endpoint status could not be refreshed. Displayed results may be out of date. <button type="button" className="nm-btn nm-btn--sm nm-btn--secondary" onClick={() => void monitorsQuery.reload()}>Retry</button></div>}

      {outageCount > 0 && !alertDismissed && (
        <div className="dash-alert dash-alert--overview-bar">
          <span className="dash-alert-dot" aria-hidden="true" />
          <strong>{offlineDevices.length > 0 ? `${offlineDevices.length} device${offlineDevices.length === 1 ? "" : "s"}` : ""}{offlineDevices.length > 0 && offlineEndpoints.length > 0 ? " and " : ""}{offlineEndpoints.length > 0 ? `${offlineEndpoints.length} endpoint${offlineEndpoints.length === 1 ? "" : "s"}` : ""} offline</strong>
          {offlineDevices.slice(0, 6).map((d: Device) => (
            <span key={d.id} className="dash-alert-tag">{d.display_name || d.hostname || d.ip_address}</span>
          ))}
          {offlineEndpoints.slice(0, Math.max(0, 6 - offlineDevices.length)).map((m) => <span key={`endpoint-${m.id}`} className="dash-alert-tag">{m.name}</span>)}
          {outageCount > 6 && (
            <span className="dash-alert-tag dash-alert-tag--more">+{outageCount - 6} more</span>
          )}
          <button type="button" className="dash-alert-link" onClick={showOutages}>
            View <IconArrowRight size={13} />
          </button>
          <button type="button" className="dash-alert-dismiss" aria-label="Dismiss alert" onClick={() => setAlertDismissed(true)}>
            &times;
          </button>
        </div>
      )}

      <ObservationsAlert
        accessToken={accessToken}
        openObservationCount={openObservationCount}
        onObservationActioned={onObservationActioned}
        onNavigate={onNavigate}
      />

      <div className="nm-pair">
        <InsightPanel hero title="Device Types" icon={<IconChartBar size={20} />} className="nm-motion-item" actions={<span className="dash-panel-meta">{typeBreakdown.length} types</span>}>
          <BarList viewId="overview.device-types" viewNoun="devices" label="Devices per device type" empty="Assign device types in inventory to see a breakdown here."
            items={typeBreakdown.map(([type, count]) => ({ label: deviceTypeOptions.find((option) => option.value === type)?.label || formatDeviceTypeLabel(type), value: count, color: deviceTypeColors.get(type) ?? resolveEntityColor(null, type) }))} />
          {vendorBreakdown.length > 0 && (
            <>
              <div className="dash-panel-divider" />
              <div className="dash-panel-sub-title">Top Vendors</div>
              <div className="dash-tag-cloud">
                {vendorBreakdown.map(([vendor, count]) => (
                  <span key={vendor} className="dash-tag">{vendor} <span className="dash-tag-count">{count}</span></span>
                ))}
              </div>
            </>
          )}
        </InsightPanel>
        <InsightPanel hero title="Top Groups" icon={<IconMap size={20} />} className="nm-motion-item"
          actions={<SpaLink href="/vlans" className="nm-btn nm-btn--sm nm-btn--ghost overview-panel-link" onNavigate={() => onNavigate("/vlans")}>Manage <IconArrowRight size={12} /></SpaLink>}>
          <BarList viewId="overview.groups" label="Devices per group" empty="Assign topology groups to devices to segment your network."
            items={groupBreakdown.map(([group, count]) => ({ label: group, value: count, color: groupColors.get(group) ?? resolveEntityColor(null, group) }))} />
        </InsightPanel>
      </div>
      <div className="nm-console nm-console--even">
        <div className="nm-console-main">
        {/* Monitoring snapshot */}
        <div className="dash-panel nm-app-panel overview-panel nm-motion-item" style={{ ["--nm-motion-i" as string]: 8 }}>
          <div className="dash-panel-header nm-app-panel-header overview-panel-header dash-panel-header--favourites">
            <OverviewPanelIdentity icon={<Star size={20} />} title="Favourites" />
            <div className="dash-panel-actions">
              <div className="overview-fav-search nm-search nm-search--toolbar">
                <Search size={14} className="nm-search-icon" aria-hidden="true" />
                <input
                  className="nm-input"
                  type="search"
                  aria-label="Search favourites"
                  value={favouriteSearch}
                  onChange={(e) => setFavouriteSearch(e.target.value)}
                  placeholder="Search favourites"
                />
              </div>
              <SpaLink href="/monitoring" className="nm-btn nm-btn--sm nm-btn--ghost overview-panel-link" onNavigate={() => onNavigate("/monitoring")}>
                View all <IconArrowRight size={12} />
              </SpaLink>
            </div>
          </div>
          <div className="dash-panel-body">
            {monLoading && favouriteDevices.length === 0 && favouriteMonitors.length === 0 ? (
              <div className="dash-device-list">
                {[1, 2, 3].map((n) => (
                  <div key={n} className="dash-device-row" style={{ gap: 10 }}>
                    <span className="skeleton-circle" style={{ width: 10, height: 10, flexShrink: 0 }} />
                    <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 5 }}>
                      <span className="skeleton-line" style={{ height: 12, width: "55%" }} />
                      <span className="skeleton-line" style={{ height: 8, width: "35%" }} />
                    </div>
                    <span className="skeleton-line" style={{ height: 12, width: 48 }} />
                  </div>
                ))}
              </div>
            ) : monDevices.length === 0 && cachedFavouriteDevices.length === 0 && favouriteMonitors.length === 0 ? (
              <div className="dash-empty-state">
                <div className="dash-empty-icon"><IconWifi size={22} /></div>
                <div className="dash-empty-title">No monitoring data yet</div>
                <div className="dash-empty-desc">The background monitor polls on the configured live ping interval.</div>
              </div>
            ) : favouriteDevices.length === 0 && favouriteMonitors.length === 0 ? (
              <div className="dash-empty-state">
                <div className="dash-empty-icon"><IconShieldCheck size={22} /></div>
                <div className="dash-empty-title">No favourites yet</div>
                <div className="dash-empty-desc">Star devices or endpoints in monitoring to pin them here.</div>
                <SpaLink href="/monitoring" className="nm-btn nm-btn--sm nm-btn--secondary" onNavigate={() => onNavigate("/monitoring")}>Go to Monitoring</SpaLink>
              </div>
            ) : visibleFavouriteDevices.length === 0 && visibleFavouriteMonitors.length === 0 ? (
              <div className="dash-empty-state">
                <div className="dash-empty-icon"><Search size={22} /></div>
                <div className="dash-empty-title">No favourites found</div>
                <div className="dash-empty-desc">Try a different device name, host, IP, endpoint, or status.</div>
              </div>
            ) : (
              <div className="dash-device-list">
                {visibleFavouriteDevices.map((d) => (
                  <div
                    key={d.device_id}
                    role="button"
                    tabIndex={0}
                    className="dash-device-row dash-device-row--favourite dash-device-row--action"
                    onClick={() => setSelectedFavouriteId(d.device_id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setSelectedFavouriteId(d.device_id);
                      }
                    }}
                  >
                    <MonStatusDot status={d.health_status} />
                    <div className="dash-device-info">
                      <span className="dash-device-name">{d.display_name ?? d.hostname ?? d.ip_address}</span>
                      {d.heartbeat.length > 0 && <HeartbeatBar beats={d.heartbeat} size="sm" />}
                    </div>
                    <UptimeBadge value={d.uptime_24h} />
                    <span className="dash-fav-rtt dash-panel-meta">
                      {d.avg_rtt_24h != null ? `${d.avg_rtt_24h.toFixed(1)} ms` : "—"}
                    </span>
                    <button
                      type="button"
                      className="fav-btn fav-btn--active"
                      aria-label="Remove from favourites"
                      title="Remove from favourites"
                      onClick={(e) => { e.stopPropagation(); onToggleFavourite(d.device_id); }}
                    >
                      <Star size={15} fill="currentColor" />
                    </button>
                  </div>
                ))}

                {visibleFavouriteMonitors.length > 0 && (
                  visibleFavouriteMonitors.map((monitor) => (
                      <div
                        key={`monitor-${monitor.id}`}
                        role="button"
                        tabIndex={0}
                        className="dash-device-row dash-device-row--favourite dash-device-row--action"
                        onClick={() => setSelectedMonitorId(monitor.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            setSelectedMonitorId(monitor.id);
                          }
                        }}
                      >
                        <MonStatusDot status={monitor.enabled ? monitor.last_status ?? "unknown" : "paused"} />
                        <div className="dash-device-info">
                          <span className="dash-device-name">{monitor.name}</span>
                          {monitor.heartbeat.length > 0 && <HeartbeatBar beats={monitor.heartbeat} size="sm" />}
                        </div>
                        <UptimeBadge value={monitor.uptime_24h != null ? monitor.uptime_24h / 100 : null} />
                        <span className="dash-fav-rtt dash-panel-meta">
                          {monitor.avg_response_time_24h != null ? `${monitor.avg_response_time_24h.toFixed(1)} ms` : "—"}
                        </span>
                        <button
                          type="button"
                          className="fav-btn fav-btn--active"
                          aria-label="Remove from favourites"
                          title="Remove from favourites"
                          onClick={(e) => { e.stopPropagation(); void unfavouriteMonitor(monitor.id); }}
                        >
                          <Star size={15} fill="currentColor" />
                        </button>
                      </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
        {/* Recently updated */}
        <div className="dash-panel nm-app-panel overview-panel nm-motion-item nm-fill" style={{ ["--nm-motion-i" as string]: 9 }}>
          <div className="dash-panel-header nm-app-panel-header overview-panel-header">
            <OverviewPanelIdentity icon={<IconDeviceDesktop size={20} />} title="Recently Updated" />
            <div className="dash-panel-actions">
              {(canWrite || canManageDiscovery) && (
                <>
                  {canWrite && <button type="button" className="nm-btn nm-btn--sm nm-btn--primary" disabled={busy} onClick={() => setShowDeviceForm(true)}>
                    + Device
                  </button>}
                  {canManageDiscovery && <button type="button" className="nm-btn nm-btn--sm" disabled={busy} onClick={() => setShowScanModal(true)}>
                    Scan
                  </button>}
                </>
              )}
              <SpaLink href="/inventory" className="nm-btn nm-btn--sm nm-btn--ghost overview-panel-link" onNavigate={() => onNavigate("/inventory")}>
                View all <IconArrowRight size={12} />
              </SpaLink>
            </div>
          </div>
          <div className="dash-panel-body">
            {actionError && <div className="form-error" style={{ margin: "0 0 12px" }}>{actionError}</div>}
            {recentDevices.length === 0 ? (
              <div className="dash-empty-state">
                <div className="dash-empty-icon"><IconDeviceDesktop size={22} /></div>
                <div className="dash-empty-title">No devices yet</div>
                <div className="dash-empty-desc">Add your first device to start mapping your network.</div>
                {(canWrite || canManageDiscovery) ? (
                  <div className="dash-empty-actions">
                    {canWrite && <button type="button" className="nm-btn nm-btn--sm nm-btn--primary" disabled={busy} aria-label="Add device" onClick={() => setShowDeviceForm(true)}><Plus size={14} aria-hidden="true" />Device</button>}
                    {canManageDiscovery && <button type="button" className="nm-btn nm-btn--sm" disabled={busy} onClick={() => setShowScanModal(true)}>Scan</button>}
                  </div>
                ) : (
                  <SpaLink href="/inventory" className="nm-btn nm-btn--sm nm-btn--secondary" onNavigate={() => onNavigate("/inventory")}>View inventory</SpaLink>
                )}
              </div>
            ) : (
              <div className="dash-device-list">
                {recentDevices.map((d) => {
                  const liveStatus = overviewDeviceHealth(d);
                  return (
                    <div key={d.id} className="dash-device-row">
                      <span className={`dash-status-dot dash-status-dot--${liveStatus}`} />
                      <div className="dash-device-info">
                        <span className="dash-device-name">{d.display_name || d.hostname || d.ip_address}</span>
                        <span className="dash-device-meta">
                          {d.ip_address}
                          {d.device_type ? ` · ${formatDeviceTypeLabel(d.device_type)}` : ""}
                          {d.os ? ` · ${d.os}` : ""}
                        </span>
                      </div>
                      <span className="dash-device-group">{d.topology_group || <span className="dash-dim">—</span>}</span>
                      <span className={`nm-status nm-status--${liveStatus}`}>{overviewDeviceHealthLabel(d)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        </div>
        <aside className="nm-console-side">
          <InsightPanel title="Current Outages" icon={<IconWifiOff size={20} />} className="nm-motion-item overview-outages-panel" label="Current Outages"
            actions={<SpaLink href="/monitoring" aria-label="Open Monitoring" className="nm-btn nm-btn--sm nm-btn--ghost overview-panel-link" onNavigate={() => onNavigate("/monitoring")}>Monitoring <IconArrowRight size={13} /></SpaLink>}>
            <div id="overview-outages" className="overview-outages-scroll" tabIndex={-1}>
              {outageCount === 0 ? <p className="tool-note nm-chart-empty">Nothing is offline right now.</p> : (
                <ul className="nm-event-list">
                  {offlineDevices.map((d: Device) => (
                    <li key={d.id}>
                      <span className="dash-status-dot dash-status-dot--offline" aria-hidden="true" />
                      <span><strong>{d.display_name || d.hostname || d.ip_address}</strong>
                        <small>{["Device", d.ip_address, d.device_type ? formatDeviceTypeLabel(d.device_type) : null, d.os, d.topology_group].filter(Boolean).join(" · ")}</small></span>
                      <time dateTime={d.last_monitored_at ?? undefined}>{d.last_monitored_at ? `Checked ${fmtTime(d.last_monitored_at)}` : "Not checked"}</time>
                    </li>
                  ))}
                  {offlineEndpoints.map((monitor) => (
                    <li key={`endpoint-${monitor.id}`}>
                      <span className="dash-status-dot dash-status-dot--offline" aria-hidden="true" />
                      <span><SpaLink href="/monitoring#endpoints" onNavigate={openEndpointMonitoring}><strong>{monitor.name}</strong></SpaLink><small>Endpoint · {monitor.url}</small></span>
                      <time dateTime={monitor.last_checked_at ?? undefined}>{monitor.last_checked_at ? `Checked ${fmtTime(monitor.last_checked_at)}` : "Not checked"}</time>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </InsightPanel>
          <InsightPanel title="Slowest Devices" icon={<Timer size={20} />} className="nm-motion-item">
            <BarList viewId="overview.slowest" viewKind="rank" label="Monitored devices with the highest average round-trip time, last 24 hours" unit=" ms" empty={monLoading ? "Loading…" : "No latency recorded yet."}
              items={slowestDevices.map((d) => ({ label: deviceName(d), value: Number((d.avg_rtt_24h ?? 0).toFixed(1)), color: "--dash-indigo" }))} />
          </InsightPanel>
          <InsightPanel title="Endpoints" icon={<Plug size={20} />} className="nm-motion-item nm-fill"
            actions={<SpaLink href="/monitoring#endpoints" aria-label="All endpoints" className="nm-btn nm-btn--sm nm-btn--ghost overview-panel-link" onNavigate={openEndpointMonitoring}>All <IconArrowRight size={13} /></SpaLink>}>
            {endpointMonitors.length === 0 ? <p className="tool-note nm-chart-empty">No endpoints monitored yet.</p> : <>
              <BarList viewId="overview.endpoints" label="Endpoints by state" max={endpointMonitors.length} items={[
                { label: "Up", value: endpointMonitors.filter((m) => m.enabled && m.last_status === "online").length, color: "--dash-green" },
                { label: "Down", value: offlineEndpoints.length, color: "--dash-red" },
                { label: "Paused", value: endpointMonitors.filter((m) => !m.enabled).length, color: "--dash-paused" },
              ]} />
            </>}
          </InsightPanel>
        </aside>
      </div>


      {showDeviceForm && (
        <DeviceForm
          busy={busy}
          device={null}
          cloneSource={null}
          deviceTypes={deviceTypeOptions}
          groups={groups}
          snmpProfiles={snmpProfiles}
          sites={sites}
          onCancel={() => setShowDeviceForm(false)}
          onSubmit={submitNewDevice}
        />
      )}
      {showScanModal && accessToken && (
        <DiscoveryModal
          accessToken={accessToken}
          canImport={canWrite}
          onCancel={() => setShowScanModal(false)}
          onImported={async () => {
            setShowScanModal(false);
            await onGraphChange();
          }}
        />
      )}
      {selectedFavouriteDevice && (
        <div
          className="mon-hero-backdrop"
          onClick={(e) => { if (e.target === e.currentTarget) setSelectedFavouriteId(null); }}
        >
          <div className="mon-hero">
            <div className={`mon-hero-header mon-hero-header--${selectedFavouriteDevice.health_status}`}>
              <div className="mon-hero-header-left">
                <MonStatusDot status={selectedFavouriteDevice.health_status} />
                <div>
                  <div className="mon-hero-name">
                    {selectedFavouriteDevice.display_name ?? selectedFavouriteDevice.hostname ?? selectedFavouriteDevice.ip_address}
                  </div>
                  <div className="mon-hero-sub">
                    {selectedFavouriteDevice.hostname && selectedFavouriteDevice.hostname !== selectedFavouriteDevice.ip_address && (
                      <span>{selectedFavouriteDevice.hostname} - </span>
                    )}
                    <span className="mon-cell-mono">{selectedFavouriteDevice.ip_address}</span>
                  </div>
                </div>
              </div>
              <button type="button" className="mon-hero-close" onClick={() => setSelectedFavouriteId(null)} title="Close">x</button>
            </div>

            <div className="mon-hero-stats">
              <div className="mon-hero-stat">
                <span className="mon-hero-stat-label">24 h uptime</span>
                <UptimeBadge value={selectedFavouriteDevice.uptime_24h} />
              </div>
              <div className="mon-hero-stat">
                <span className="mon-hero-stat-label">7 d uptime</span>
                <UptimeBadge value={selectedFavouriteDevice.uptime_7d} />
              </div>
              <div className="mon-hero-stat">
                <span className="mon-hero-stat-label">Avg RTT (24 h)</span>
                <strong className="mon-hero-stat-val">{fmtRtt(selectedFavouriteDevice.avg_rtt_24h)}</strong>
              </div>
              {favouriteAnalysis?.current_rtt_ms != null && (
                <div className="mon-hero-stat">
                  <span className="mon-hero-stat-label">Current RTT</span>
                  <strong className="mon-hero-stat-val">{fmtRtt(favouriteAnalysis.current_rtt_ms)}</strong>
                </div>
              )}
              <div className="mon-hero-stat">
                <span className="mon-hero-stat-label">Last checked</span>
                <strong className="mon-hero-stat-val">{fmtTime(selectedFavouriteDevice.last_checked)}</strong>
              </div>
            </div>

            <div className="mon-hero-body">
              <div className="mon-hero-cols">
                <div className="mon-hero-col">
                  {favouriteAnalysis && (
                    <div className="mon-hero-section">
                      <div className="mon-hero-section-title">
                        Analysis
                        <span className="dash-panel-meta">7-day baseline</span>
                      </div>
                      <div className="mon-analysis-body">
                        <div className="mon-analysis-row">
                          <span className="dash-panel-meta">Trend</span>
                          <TrendBadge trend={favouriteAnalysis.trend} pct={favouriteAnalysis.trend_pct} />
                        </div>
                        <div className="mon-analysis-row">
                          <span className="dash-panel-meta">Anomaly</span>
                          <AnomalyBadge level={favouriteAnalysis.anomaly_level} score={favouriteAnalysis.anomaly_score} />
                        </div>
                        {favouriteAnalysis.baseline_rtt_ms !== null && (
                          <div className="mon-analysis-row">
                            <span className="dash-panel-meta">Baseline RTT</span>
                            <span className="mon-analysis-val">
                              {favouriteAnalysis.baseline_rtt_ms.toFixed(1)} ms
                              {favouriteAnalysis.rtt_stddev !== null && (
                                <span className="dash-panel-meta"> +/- {favouriteAnalysis.rtt_stddev.toFixed(1)}</span>
                              )}
                            </span>
                          </div>
                        )}
                        <div className="mon-analysis-row">
                          <span className="dash-panel-meta">Flaps (24 h)</span>
                          <span className={`mon-analysis-val${favouriteAnalysis.flap_count_24h >= 4 ? " mon-analysis-val--warn" : ""}`}>
                            {favouriteAnalysis.flap_count_24h}
                          </span>
                        </div>
                        {favouriteAnalysis.longest_outage_minutes !== null && (
                          <div className="mon-analysis-row">
                            <span className="dash-panel-meta">Longest outage (7 d)</span>
                            <span className="mon-analysis-val">{fmtDuration(favouriteAnalysis.longest_outage_minutes)}</span>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {selectedFavouriteDevice.latest_port_results.length > 0 && (
                    <div className="mon-hero-section">
                      <div className="mon-hero-section-title">
                        Service Status
                        <span className="dash-panel-meta">latest check</span>
                      </div>
                      <div className="mon-port-rows">
                        {selectedFavouriteDevice.latest_port_results.map((r) => (
                          <div key={r.target_id ?? `${r.label}-${r.port}`} className="mon-port-row">
                            <span className={`mon-dot mon-dot-${r.open ? "online" : "offline"}`} />
                            <span className="mon-port-label">{r.label}</span>
                            <span className="dash-panel-meta">{r.check_type.toUpperCase()} :{r.port}</span>
                            <span className={`mon-port-status mon-port-status--${r.open ? "open" : "closed"}`}>
                              {r.open ? "Open" : "Closed"}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {favouriteHistory.length > 0 && (() => {
                    const incidents = computeIncidents(favouriteHistory);
                    if (incidents.length === 0) return null;
                    return (
                      <div className="mon-hero-section">
                        <div className="mon-hero-section-title">
                          Incident Log
                          <span className="dash-panel-meta">{incidents.length} incident{incidents.length !== 1 ? "s" : ""}</span>
                        </div>
                        <div className="incident-log">
                          {incidents.map((inc, i) => {
                            const startTs = new Date(inc.start).getTime();
                            const endTs = inc.end ? new Date(inc.end).getTime() : Date.now();
                            const firedEvents = favouriteAlertEvents.filter((ev) => {
                              const t = new Date(ev.fired_at).getTime();
                              return t >= startTs - 5 * 60_000 && t <= endTs + 5 * 60_000;
                            });
                            return (
                              <div key={i} className={`incident-row${inc.end === null ? " incident-row--active" : ""}`}>
                                <span className={`mon-dot mon-dot-${inc.end === null ? "offline" : "unknown"}`} />
                                <div className="incident-row-body">
                                  <span className="incident-time">{fmtDateTime(inc.start)}</span>
                                  <span className="dash-panel-meta">to</span>
                                  <span className="incident-time">{inc.end ? fmtDateTime(inc.end) : "now"}</span>
                                  {firedEvents.length > 0 && (
                                    <span className="incident-alert-tag" title={firedEvents.map((event) => event.alert_rule_name).join(", ")}>
                                      {firedEvents.length} alert{firedEvents.length !== 1 ? "s" : ""} fired
                                    </span>
                                  )}
                                </div>
                                {inc.end === null ? (
                                  <span className="incident-badge incident-badge--active">Ongoing</span>
                                ) : (
                                  <span className="incident-badge">{fmtDuration(inc.durationMin!)}</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}
                </div>

                <div className="mon-hero-col">
                  <div className="mon-hero-section">
                    <div className="mon-hero-section-title">
                      Heartbeat
                      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span className="dash-panel-meta hb-inspect-hint">hover or click to inspect</span>
                        <select
                          className="mon-hours-select"
                          value={favouriteHistoryHours}
                          onChange={(e) => setFavouriteHistoryHours(Number(e.target.value))}
                        >
                          <option value={6}>Last 6 h</option>
                          <option value={24}>Last 24 h</option>
                          <option value={72}>Last 3 days</option>
                          <option value={168}>Last 7 days</option>
                        </select>
                      </span>
                    </div>
                    <div className="mon-heartbeat-body">
                      {favouriteHistoryLoading
                        ? <PanelSkeleton lines={2} />
                        : <HeartbeatTimeline history={favouriteHistory} hours={favouriteHistoryHours} />
                      }
                    </div>
                  </div>

                  <div className="mon-hero-section">
                    <div className="mon-hero-section-title">Response Time</div>
                    <div className="mon-chart-body">
                      {favouriteHistoryLoading ? (
                        <PanelSkeleton lines={3} />
                      ) : (
                        <>
                          <RttSparkline data={favouriteHistory} />
                          {favouriteHistory.length > 0 && (
                            <p className="dash-panel-meta" style={{ margin: "6px 0 0" }}>
                              {favouriteHistory.length} data points - latest {fmtTime(favouriteHistory[favouriteHistory.length - 1].checked_at)}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

          </div>
        </div>
      )}

      {selectedMonitor && createPortal(
        <div
          className="mon-hero-backdrop monitor-http-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedMonitor.name} monitor overview`}
          onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedMonitorId(null); }}
        >
          <MonitorDetails monitor={selectedMonitor} history={monitorHistory} historyLoading={monitorHistoryLoading} onClose={() => setSelectedMonitorId(null)} />
        </div>,
        document.body,
      )}
    </section>
  );
}
